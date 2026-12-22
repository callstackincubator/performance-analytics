package com.callstack.performanceanalytics

import android.content.Context
import android.os.Build
import android.os.PowerManager
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

/**
 * Lab-mode streamer (mirrors the iOS `LabSink`). Only started by `AnalyticsNativeSdk.setup` when `LabMode.resolve` returned a
 * config. Samples on its own timer, buffers in memory, and speaks the shared `/lab` protocol to the host:
 *
 *   POST <host>/lab/samples  {"v":2,"batchId":<uuid>,"samples":[{"seq","tm","cpuMs","memBytes"}],"pings":[{"t0","t1","th"}],
 *                             "events":[{"name","kind","tm","start"?,"dur"?,"detail"?}]?,
 *                             "lostEvents":{"count","from","to"}?, "states":[{"id","tag","tm","thermal",...}]?, "thermal": <0-6, now>?,
 *                             "readUs", "clock":{...}?, "sendTm", "held", "drain"?}
 *   POST <host>/lab/retry    same payload and ID. Older hosts reject retries instead of double-counting.
 *   POST <host>/lab/ping     {} -> {"th": <host epoch ms>}
 *   GET  <host>/lab/control?reconnectMs&deliveryMs[&ack=<id>]  long poll, re-armed after every reply ->
 *        {"id","cmd":"open","maxMs"} | {"id","cmd":"close"} | {"id","cmd":"snapshot","tag"} | {"id":0,"cmd":"noop"}
 *
 * `tm`/`t0`/`t1`/`sendTm` are monotonic ms (`System.nanoTime`, CLOCK_MONOTONIC), the clock `appStartNanos` uses. The wall clock is
 * never used. Windows come only from the host's `/lab/control` commands. Network I/O happens only while no window is open:
 * `open` buffers for at most `maxMs`, `close` takes a last sample, so the window ends before the SDK's own network work, then flushes,
 * runs a ping burst and posts a batch tagged `drain`. `lostEvents` says how many events never reached the host, and between which
 * event times (see [LabEventBuffer]). The control poll is re-armed whenever it ends, even inside a window, so a dropped poll never
 * strands the host's `close`. Each poll tells the host this SDK's own limits, so it knows how long to wait: `reconnectMs` until the
 * next poll after a failure, `deliveryMs` for one batch.
 *
 * Per sample: `cpuMs` is the cumulative process CPU time (`Process.getElapsedCpuTime`, ms, no file read), `memBytes` is
 * RssAnon + VmSwap from `/proc/self/status` (a kept-open descriptor, not PSS). `readUs` is the mean cost of one sample's two reads
 * in the batch (the observer cost). Frames ride as one `app.frames` event per tick (see [LabFrameStats]); FCP and the app's marks/measures
 * as events too. Device state: a `snapshot` command collects `LabDeviceState` (between windows only) into a `states` entry; `thermal` (raw
 * `PowerManager` status) rides every batch and a change is an `app.thermal` event (`detail`: from, to).
 *
 * Threads: `q` owns all state and sampling; `net` does blocking POSTs (so a slow host never delays a sample); `control` holds the
 * long poll. Replies are marshalled back onto `q`.
 */
internal class LabSink(private val config: LabModeConfig, context: Context) {
  private val appContext: Context = context.applicationContext ?: context
  private val q: ScheduledExecutorService = Executors.newSingleThreadScheduledExecutor { Thread(it, "MargeloAnalyticsLab") }
  private val net = Executors.newSingleThreadExecutor { Thread(it, "MargeloAnalyticsLabNet") }
  private val control = Executors.newSingleThreadExecutor { Thread(it, "MargeloAnalyticsLabControl").apply { isDaemon = true } }

  private val samples = ArrayList<JSONObject>()
  private val events = LabEventBuffer(MAX_BUFFERED_EVENTS)
  private val states = ArrayList<JSONObject>()
  private val pings = ArrayList<JSONObject>()
  private val group = ArrayList<DoubleArray>() // t0, t1, th
  private var bestClock: JSONObject? = null
  private var seq = 0
  private var lastFlushMs = 0.0
  private var lastFramesMs = 0.0
  private val window = LabWindow()
  private var expiry: ScheduledFuture<*>? = null
  private var drainId: Int? = null
  private var controlDisabled = false
  private var controlBackoffMs = CONTROL_BACKOFF_MIN_MS
  private var readNs = 0L
  private var readCount = 0
  private val statusReader = LabProc.Reader("/proc/self/status")
  private val thermal = LabDeviceState.ThermalTracker(null)
  private var thermalListener: Any? = null

  fun start() {
    FrameCollector.labEnabled = true
    q.execute {
      lastFlushMs = nowMs()
      lastFramesMs = lastFlushMs
      q.scheduleAtFixedRate({ guarded { tick() } }, 0L, config.sampleIntervalMs, TimeUnit.MILLISECONDS)
      armControl(null)
      startThermal()
      AnalyticsLogger.i("Lab sink started intervalMs=${config.sampleIntervalMs} host=${config.host}")
    }
  }

  // MARK: - Device state (q)

  /** Seeds the thermal status and listens for changes (API 29+); each change is an `app.thermal` event. Older devices report none. */
  private fun startThermal() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return
    val initial = MetricsCollector.currentThermalStatus(appContext) ?: return
    thermal.change(initial) // first reading: seeds, no event
    try {
      val pm = appContext.getSystemService(Context.POWER_SERVICE) as PowerManager
      val listener = PowerManager.OnThermalStatusChangedListener { status -> guarded { thermalChanged(status) } } // runs on q
      thermalListener = listener
      pm.addThermalStatusListener(q, listener)
    } catch (e: Throwable) {
      AnalyticsLogger.w("Lab thermal listener unavailable.", e)
    }
  }

  private fun thermalChanged(status: Int) {
    val detail = thermal.change(status) ?: return
    events.add(eventJson(LabDeviceState.THERMAL_EVENT, "native", nowMs(), null, null, detail))
  }

  /** Collects the device state for a `snapshot` command and buffers it for the next batch. Only called between windows. */
  private fun snapshotState(id: Int, tag: String) {
    val snap = LabDeviceState.collect(appContext)
    if (states.size >= MAX_BUFFERED_STATES) states.removeAt(0)
    states.add(snap.wire(nowMs(), id, tag))
  }

  /**
   * Buffers an event for the next batch; no I/O. `tm` is when it happened (a measure's end) in monotonic ms (`System.nanoTime() / 1e6`).
   * `kind` is `native` (SDK-owned), `mark` or `measure` (the app's own `performance.mark` / `performance.measure`).
   */
  fun recordEvent(name: String, kind: String, tm: Double, startMs: Double? = null, durationMs: Double? = null, detail: Map<String, String>? = null) =
    q.execute { guarded { events.add(eventJson(name, kind, tm, startMs, durationMs, detail)) } }

  /** Frames committed since the previous sample, as one `app.frames` event spanning that interval (`start`..`tm`, `dur`). */
  private fun recordFrames(now: Double) {
    val start = lastFramesMs
    lastFramesMs = now
    val detail = FrameCollector.labStats.takeDetail() ?: return
    events.add(eventJson(FRAMES_EVENT, "native", now, start, now - start, detail))
  }

  // MARK: - Sampling (q)

  private fun tick() {
    if (window.expired(nowMs())) {
      releaseWindow()
      return
    }
    val now = takeSample()
    if (now - lastFlushMs >= config.flushIntervalMs - 1) {
      window.periodicFlush()
      sendNext()
    }
  }

  /** Buffers the CPU, memory and frames up to now. Returns the time of the sample. */
  private fun takeSample(): Double {
    val now = nowMs()
    val t = System.nanoTime()
    seq += 1
    val sample = config.sample(seq, now, { LabProc.cpuMs() }, { statusReader.read()?.let(LabProc::memoryBytes) })
    readNs += System.nanoTime() - t
    readCount += 1
    if (samples.size >= MAX_BUFFERED_SAMPLES) samples.subList(0, samples.size - MAX_BUFFERED_SAMPLES + 1).clear()
    samples.add(sample)
    recordFrames(now)
    return now
  }

  private fun hold(maxMs: Double) {
    val duration = window.open(nowMs(), maxMs)
    expiry?.cancel(false)
    expiry = q.schedule({ guarded { releaseWindow() } }, (duration * 1_000_000).toLong(), TimeUnit.NANOSECONDS)
    drainId = null
    group.clear()
  }

  private fun releaseWindow() {
    if (!window.held) return
    takeSample()
    closeWindow()
  }

  // MARK: - Control channel

  private fun armControl(ack: Int?) {
    if (controlDisabled) return
    val url = config.host + controlPath(ack)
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
      q.execute { guarded { controlReply(status, body, ack) } }
    }
  }

  /** `ack` is what the finished poll carried: a failed poll may not have delivered it, so the next one carries it again. */
  private fun controlReply(status: Int?, body: String?, ack: Int?) {
    if (status == 404 || status == 405) { controlDisabled = true; return } // host has no control channel: nothing to poll
    val json = if (status == 200 && body != null) try { JSONObject(body) } catch (_: Throwable) { null } else null
    val cmd = json?.optString("cmd")
    if (json == null || cmd.isNullOrEmpty()) {
      val delay = controlBackoffMs
      controlBackoffMs = (controlBackoffMs * 2).coerceAtMost(CONTROL_BACKOFF_MAX_MS)
      q.schedule({ guarded { armControl(ack) } }, delay, TimeUnit.MILLISECONDS)
      return
    }
    controlBackoffMs = CONTROL_BACKOFF_MIN_MS
    val id = json.optInt("id", 0)
    when (cmd) {
      "open" -> {
        hold(json.optDouble("maxMs", LabMode.MAX_HOLD_MS.toDouble()))
        armControl(id) // confirms the window is open; the request after this one is the idle poll
      }
      "close" -> {
        // the host reads the window's CPU up to its first sample after the end: take it before any of the work below
        takeSample()
        drainId = id
        armControl(id) // before the burst, so no control I/O lands in the host's flush window
        closeWindow()
      }
      "snapshot" -> {
        snapshotState(id, json.optString("tag", "snapshot"))
        armControl(id)
      }
      else -> armControl(null)
    }
  }

  /** Host-initiated close: flush, ping burst, and a final batch tagged `drain`. Works whether or not the hold still runs. */
  private fun closeWindow() {
    expiry?.cancel(false)
    expiry = null
    window.close()
    sendNext()
  }

  // MARK: - Transport

  private fun sendNext() {
    when (window.takePost()) {
      LabWindow.Post.SAMPLES -> flush(null)
      LabWindow.Post.RETRY -> sendBatch("/lab/retry", checkNotNull(window.retryBody))
      LabWindow.Post.PING -> sendPing()
      LabWindow.Post.DRAIN -> {
        flush(drainId)
        drainId = null
      }
      null -> return
    }
  }

  private fun flush(drain: Int?) {
    lastFlushMs = nowMs()
    val body = JSONObject()
      .put("v", 2)
      .put("batchId", UUID.randomUUID().toString())
      .put("samples", JSONArray(samples))
      .put("pings", JSONArray(pings))
      .put("sendTm", lastFlushMs)
      .put("held", window.held)
    thermal.current?.let { body.put("thermal", it) }
    events.moveTo(body)
    if (states.isNotEmpty()) body.put("states", JSONArray(states))
    if (readCount > 0) body.put("readUs", readNs / 1000.0 / readCount)
    bestClock?.let { body.put("clock", it) }
    if (drain != null) body.put("drain", drain)
    samples.clear()
    states.clear()
    pings.clear()
    bestClock = null
    readNs = 0L
    readCount = 0
    sendBatch("/lab/samples", body.toString())
  }

  private fun sendBatch(path: String, body: String) {
    post(path, body) { reply ->
      q.execute { guarded {
        if (reply == null) {
          val delay = window.retryDelayMs(body)
          if (delay == null) {
            events.batchLost()
            AnalyticsLogger.e("Lab batch delivery failed after three attempts.")
            sendNext()
          } else {
            q.schedule({
              guarded {
                window.retryReady()
                sendNext()
              }
            }, delay, TimeUnit.MILLISECONDS)
          }
          return@guarded
        }
        window.completePost()
        sendNext()
      } }
    }
  }

  private fun sendPing() {
    val t0 = nowMs()
    post("/lab/ping", "{}") { reply ->
      val t1 = nowMs()
      q.execute { guarded {
        if (window.completePost() && reply != null) {
          val th = JSONObject(reply).getDouble("th")
          if (th.isFinite()) recordPing(t0, t1, th)
        }
        sendNext()
      } }
    }
  }

  private fun recordPing(t0: Double, t1: Double, th: Double) {
    pings.add(JSONObject().put("t0", t0).put("t1", t1).put("th", th))
    group.add(doubleArrayOf(t0, t1, th))
    if (group.size < LabWindow.PINGS_PER_GROUP) return
    val best = group.minByOrNull { it[1] - it[0] } ?: return
    bestClock = JSONObject().put("t0", best[0]).put("t1", best[1]).put("th", best[2]).put("rtt", best[1] - best[0]).put("n", group.size)
    group.clear()
  }

  private fun post(path: String, body: String, reply: (String?) -> Unit) {
    net.execute {
      var out: String? = null
      try {
        val c = open(config.host + path, "POST", readTimeoutMs = POST_READ_TIMEOUT_MS)
        try {
          c.doOutput = true
          c.setRequestProperty("Content-Type", "application/json")
          val bytes = body.toByteArray(Charsets.UTF_8)
          // Keep replay under LabWindow's control even if the connection drops after the write.
          c.setFixedLengthStreamingMode(bytes.size)
          c.outputStream.use { it.write(bytes) }
          if (c.responseCode in 200..299) {
            // A 204 acknowledges the batch. Only ping responses need a body.
            out = if (c.responseCode == 204) "" else c.inputStream.bufferedReader().use { it.readText() }
          } else {
            AnalyticsLogger.w("Lab POST failed. path=$path status=${c.responseCode}")
          }
        } finally {
          c.disconnect()
        }
      } catch (error: Throwable) {
        // Any failure is a failed post: an exception escaping this executor would kill the app.
        AnalyticsLogger.w("Lab POST failed. path=$path", error)
      } finally {
        reply(out)
      }
    }
  }

  private fun open(url: String, method: String, readTimeoutMs: Int): HttpURLConnection =
    (URL(url).openConnection() as HttpURLConnection).apply {
      requestMethod = method
      connectTimeout = CONNECT_TIMEOUT_MS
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
    private const val MAX_BUFFERED_SAMPLES = 20_000
    private const val MAX_BUFFERED_EVENTS = 2_000
    private const val MAX_BUFFERED_STATES = 50
    private const val CONNECT_TIMEOUT_MS = 3_000
    private const val POST_READ_TIMEOUT_MS = 5_000
    private const val CONTROL_BACKOFF_MIN_MS = 500L
    private const val CONTROL_BACKOFF_MAX_MS = 5_000L

    internal fun controlPath(ack: Int?): String {
      val reconnectMs = CONTROL_BACKOFF_MAX_MS + CONNECT_TIMEOUT_MS
      val deliveryMs = LabWindow.deliveryMs(postTimeoutMs = (CONNECT_TIMEOUT_MS + POST_READ_TIMEOUT_MS).toLong())
      return "/lab/control?reconnectMs=$reconnectMs&deliveryMs=$deliveryMs" + (ack?.let { "&ack=$it" } ?: "")
    }

    /** Event of the frames committed in one sample interval (`detail`: frames, late, hitchMs, overrunMs, worstOverrunMs). */
    const val FRAMES_EVENT = "app.frames"

    internal fun eventJson(name: String, kind: String, tm: Double, startMs: Double?, durationMs: Double?, detail: Map<String, String>?): JSONObject {
      val e = JSONObject().put("name", name).put("kind", kind).put("tm", tm)
      if (startMs != null) e.put("start", startMs)
      if (durationMs != null) e.put("dur", durationMs)
      if (!detail.isNullOrEmpty()) e.put("detail", JSONObject(detail))
      return e
    }

    fun nowMs(): Double = System.nanoTime() / 1e6
  }
}
