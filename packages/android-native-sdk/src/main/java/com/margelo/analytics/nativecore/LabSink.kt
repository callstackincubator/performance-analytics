package com.margelo.analytics.nativecore

import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit

/**
 * Lab-mode streamer (mirrors the iOS `LabSink`). Only started by `AnalyticsNativeSdk.setup` when `LabMode.resolve` returned a
 * config. Samples on its own timer, buffers in memory, and speaks the shared `/lab` protocol to the host:
 *
 *   POST <host>/lab/samples  {"v":2,"samples":[{"seq","tm","cpuMs","cpuTicks","memBytes"}],"pings":[{"t0","t1","th"}],
 *                             "clkTck", "readUs", "clock":{...}?, "sendTm", "held", "drain"?}
 *   POST <host>/lab/ping     {} -> {"th": <host epoch ms>, "hold"?: <ms>}
 *   GET  <host>/lab/control[?ack=<id>]  long poll, re-armed after every reply ->
 *        {"id","cmd":"open","maxMs"} | {"id","cmd":"close"} | {"id","cmd":"snapshot","tag"} | {"id":0,"cmd":"noop"}
 *
 * `tm`/`t0`/`t1`/`sendTm` are monotonic ms (`System.nanoTime`, CLOCK_MONOTONIC), the clock `appStartNanos` uses. The wall clock is
 * never used. Network I/O happens only while no measurement window is open: `open` buffers for at most `maxMs`, `close`
 * flushes, runs a ping burst and posts a batch tagged `drain`.
 *
 * Per sample: `cpuTicks` is the raw cumulative tick counter (`clkTck` per batch converts it), `cpuMs` the same in ms,
 * `memBytes` is RssAnon + VmSwap from `/proc/self/status` (not PSS). `readUs` is the mean cost of one sample's two /proc reads
 * in the batch (the observer cost). Device state (`snapshot`) and frames are later tickets: a `snapshot` is only acknowledged.
 *
 * Threads: `q` owns all state and sampling; `net` does blocking POSTs (so a slow host never delays a sample); `control` holds the
 * long poll. Replies are marshalled back onto `q`.
 */
internal class LabSink(private val config: LabModeConfig) {
  private val q: ScheduledExecutorService = Executors.newSingleThreadScheduledExecutor { Thread(it, "MargeloAnalyticsLab") }
  private val net = Executors.newSingleThreadExecutor { Thread(it, "MargeloAnalyticsLabNet") }
  private val control = Executors.newSingleThreadExecutor { Thread(it, "MargeloAnalyticsLabControl").apply { isDaemon = true } }

  private val samples = ArrayList<JSONObject>()
  private val pings = ArrayList<JSONObject>()
  private val group = ArrayList<DoubleArray>() // t0, t1, th
  private var bestClock: JSONObject? = null
  private var seq = 0
  private var lastFlushMs = 0.0
  private var holdDeadlineMs: Double? = null
  private var burstRemaining = 0
  private var drainId: Int? = null
  private var controlDisabled = false
  private var controlBackoffMs = 500L
  private var controlNeedsRearm = false
  private var windowApiUsed = false
  private var readNs = 0L
  private var readCount = 0
  private val clkTck: Long = try {
    android.system.Os.sysconf(android.system.OsConstants._SC_CLK_TCK).takeIf { it > 0 } ?: 100L
  } catch (_: Throwable) {
    100L
  }

  fun start() {
    q.execute {
      lastFlushMs = nowMs()
      q.scheduleAtFixedRate({ guarded { tick() } }, 0L, config.sampleIntervalMs, TimeUnit.MILLISECONDS)
      armControl(null)
      AnalyticsLogger.i("Lab sink started intervalMs=${config.sampleIntervalMs} host=${config.host}")
    }
  }

  /** Open a measurement window from the JS API: keep sampling, no network I/O until [release] or `maxMs` elapse. */
  fun holdFlush(maxMs: Double) = q.execute { hold(maxMs) }

  fun release() = q.execute { releaseWindow() }

  // MARK: - Sampling (q)

  private fun tick() {
    val now = nowMs()
    val t = System.nanoTime()
    val stat = LabProc.read("/proc/self/stat")
    val ticks = stat?.let { LabProc.cpuTicks(it) }
    val status = LabProc.read("/proc/self/status")
    val mem = status?.let { LabProc.memoryBytes(it) }
    readNs += System.nanoTime() - t
    readCount += 1
    seq += 1
    val sample = JSONObject().put("seq", seq).put("tm", now)
    if (ticks != null) sample.put("cpuTicks", ticks).put("cpuMs", ticks * 1000.0 / clkTck)
    if (mem != null) sample.put("memBytes", mem)
    if (samples.size >= MAX_BUFFERED_SAMPLES) samples.subList(0, samples.size - MAX_BUFFERED_SAMPLES + 1).clear()
    samples.add(sample)

    val deadline = holdDeadlineMs
    if (deadline != null) {
      if (now >= deadline) releaseWindow()
      return
    }
    if (burstRemaining == 0 && now - lastFlushMs >= config.flushIntervalMs - 1) {
      flush(now)
      if (!windowApiUsed) sendPing() // continuous mode: one ping per flush
    }
  }

  private fun hold(maxMs: Double) {
    windowApiUsed = true
    holdDeadlineMs = nowMs() + maxMs.coerceIn(0.0, LabMode.MAX_HOLD_MS.toDouble())
  }

  private fun releaseWindow() {
    if (holdDeadlineMs == null) return
    holdDeadlineMs = null
    flush(nowMs())
    burstRemaining = PINGS_PER_GROUP
    sendPing()
    if (controlNeedsRearm) armControl(null)
  }

  // MARK: - Control channel

  private fun armControl(ack: Int?) {
    if (controlDisabled) return
    if (holdDeadlineMs != null && ack == null) { controlNeedsRearm = true; return } // no reconnects inside a window
    controlNeedsRearm = false
    val url = config.host + "/lab/control" + (ack?.let { "?ack=$it" } ?: "")
    control.execute {
      var status: Int? = null
      var body: String? = null
      try {
        val c = open(url, "GET", readTimeoutMs = 60_000)
        status = c.responseCode
        if (status == 200) body = c.inputStream.bufferedReader().use { it.readText() }
        c.disconnect()
      } catch (_: Throwable) {
        // handled as a failed poll below
      }
      q.execute { guarded { controlReply(status, body) } }
    }
  }

  private fun controlReply(status: Int?, body: String?) {
    if (status == 404 || status == 405) { controlDisabled = true; return } // host predates the control channel
    val json = if (status == 200 && body != null) try { JSONObject(body) } catch (_: Throwable) { null } else null
    val cmd = json?.optString("cmd")
    if (json == null || cmd.isNullOrEmpty()) {
      val delay = controlBackoffMs
      controlBackoffMs = (controlBackoffMs * 2).coerceAtMost(5_000L)
      q.schedule({ guarded { armControl(null) } }, delay, TimeUnit.MILLISECONDS)
      return
    }
    controlBackoffMs = 500L
    val id = json.optInt("id", 0)
    when (cmd) {
      "open" -> {
        hold(json.optDouble("maxMs", LabMode.MAX_HOLD_MS.toDouble()))
        armControl(id) // confirms the window is open; the request after this one is the idle poll
      }
      "close" -> {
        drainId = id
        armControl(id) // before the burst, so no control I/O lands in the host's flush window
        closeWindow()
      }
      else -> armControl(if (cmd == "snapshot") id else null) // snapshot: device state is ticket 4.4, acknowledged only
    }
  }

  /** Host-initiated close: flush, ping burst, and a final batch tagged `drain`. Works whether or not the hold still runs. */
  private fun closeWindow() {
    holdDeadlineMs = null
    if (burstRemaining > 0) return // a release is already pinging: its final batch carries `drain`
    burstRemaining = PINGS_PER_GROUP // set first so the buffer flush below is not tagged as the drain
    flush(nowMs())
    sendPing()
  }

  // MARK: - Transport

  private fun flush(now: Double) {
    lastFlushMs = now
    if (samples.isEmpty() && pings.isEmpty() && bestClock == null) return
    val body = JSONObject()
      .put("v", 2)
      .put("samples", JSONArray(samples))
      .put("pings", JSONArray(pings))
      .put("clkTck", clkTck)
      .put("sendTm", now)
      .put("held", holdDeadlineMs != null)
    if (readCount > 0) body.put("readUs", readNs / 1000.0 / readCount)
    bestClock?.let { body.put("clock", it) }
    val drain = drainId
    if (burstRemaining == 0 && drain != null) body.put("drain", drain)
    samples.clear()
    pings.clear()
    bestClock = null
    readNs = 0L
    readCount = 0
    post("/lab/samples", body.toString(), null)
  }

  private fun sendPing() {
    val t0 = nowMs()
    post("/lab/ping", "{}") { reply ->
      val t1 = nowMs()
      q.execute {
        guarded {
          val th = reply?.let { try { JSONObject(it).optDouble("th", Double.NaN) } catch (_: Throwable) { Double.NaN } }
          if (th != null && !th.isNaN()) recordPing(t0, t1, th)
          advanceBurst()
        }
      }
    }
  }

  private fun recordPing(t0: Double, t1: Double, th: Double) {
    pings.add(JSONObject().put("t0", t0).put("t1", t1).put("th", th))
    group.add(doubleArrayOf(t0, t1, th))
    if (group.size < PINGS_PER_GROUP) return
    val best = group.minByOrNull { it[1] - it[0] } ?: return
    bestClock = JSONObject().put("t0", best[0]).put("t1", best[1]).put("th", best[2]).put("rtt", best[1] - best[0]).put("n", group.size)
    group.clear()
  }

  private fun advanceBurst() {
    if (burstRemaining <= 0) return
    burstRemaining -= 1
    if (burstRemaining > 0) { sendPing(); return }
    flush(nowMs()) // deliver the pings / best clock
    drainId = null
  }

  /** Blocking POST on the net thread. `reply` gets the body on 2xx with a body (ping), null on failure or empty. */
  private fun post(path: String, body: String, reply: ((String?) -> Unit)?) {
    net.execute {
      var out: String? = null
      try {
        val c = open(config.host + path, "POST", readTimeoutMs = 5_000)
        c.doOutput = true
        c.setRequestProperty("Content-Type", "application/json")
        c.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
        if (c.responseCode in 200..299) out = try { c.inputStream.bufferedReader().use { it.readText() } } catch (_: Throwable) { null }
        c.disconnect()
      } catch (_: Throwable) {
        // host unreachable: the batch is dropped, sampling goes on
      }
      reply?.invoke(out)
    }
  }

  private fun open(url: String, method: String, readTimeoutMs: Int): HttpURLConnection =
    (URL(url).openConnection() as HttpURLConnection).apply {
      requestMethod = method
      connectTimeout = 3_000
      readTimeout = readTimeoutMs
      useCaches = false
    }

  private inline fun guarded(block: () -> Unit) {
    try {
      block()
    } catch (error: Throwable) {
      AnalyticsLogger.w("Lab sink error.", error)
    }
  }

  companion object {
    private const val PINGS_PER_GROUP = 5
    private const val MAX_BUFFERED_SAMPLES = 20_000

    fun nowMs(): Double = System.nanoTime() / 1e6
  }
}
