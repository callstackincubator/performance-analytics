package com.callstack.performanceanalytics

import android.content.Context
import org.json.JSONObject

/** Resolved lab-mode configuration. Exists only when the build opted in (see [LabMode.compiledIn]). */
internal data class LabModeConfig(
  /** Lab host origin (scheme + host + port); reached through `adb reverse`. */
  val host: String,
  val sampleIntervalMs: Long,
  val metrics: Set<LabMetric>,
  /** Flush cadence when no measurement window is open. */
  val flushIntervalMs: Long = LabMode.DEFAULT_FLUSH_INTERVAL_MS
) {
  inline fun sample(seq: Int, now: Double, cpu: () -> Double, memory: () -> Long?): JSONObject {
    val sample = JSONObject().put("seq", seq).put("tm", now)
    if (LabMetric.CPU in metrics) sample.put("cpuMs", cpu())
    if (LabMetric.MEMORY in metrics) memory()?.let { sample.put("memBytes", it) }
    return sample
  }
}

/** JS-side overrides (`AnalyticsConfig.lab`). Only honored when lab mode is enabled. */
internal data class LabOverrides(val sampleIntervalMs: Double?, val metrics: List<String>?)

internal enum class LabMetric(val key: String) {
  CPU("cpu"), MEMORY("memory")
}

/**
 * Local-only "lab mode" gate (mirrors the iOS `LabMode`).
 *
 * Lab mode is on only if the app was built with the `CALLSTACK_REGRESSION_LAB` BuildConfig flag, which `callstack regression`'s
 * `perf.init.gradle` injects into the app's release build (`buildConfigField boolean CALLSTACK_REGRESSION_LAB = true`).
 * Anything else leaves the SDK exactly as in a normal build (10 s default, 1 s floor, no lab sink).
 *
 * The host is fixed: `callstack regression` runs `adb reverse tcp:[LAB_DEVICE_PORT] tcp:<sink port>`, so the app always dials
 * `127.0.0.1:[LAB_DEVICE_PORT]` and no launch argument is needed (a deep-link launch carries none).
 */
internal object LabMode {
  const val FLAG_FIELD = "CALLSTACK_REGRESSION_LAB"

  /** Device-side port of `adb reverse`; must match `ANDROID_LAB_PORT` in callstack regression. */
  const val LAB_DEVICE_PORT = 38917
  const val DEFAULT_HOST = "http://127.0.0.1:$LAB_DEVICE_PORT"

  const val DEFAULT_LAB_INTERVAL_MS = 100L
  const val LAB_INTERVAL_FLOOR_MS = 100L
  const val NORMAL_INTERVAL_FLOOR_MS = 1_000L
  const val DEFAULT_FLUSH_INTERVAL_MS = 250L
  const val MAX_HOLD_MS = 60_000L

  /**
   * True when the host app's `BuildConfig` carries `CALLSTACK_REGRESSION_LAB = true`. Read reflectively: the SDK ships as a prebuilt
   * AAR, so only the app's own BuildConfig can be switched per build. Absent class or field means off.
   */
  fun compiledIn(context: Context): Boolean = compiledIn(context.packageName, context.applicationInfo.className)

  /** The same check with its inputs injected, so it is unit-testable. `applicationClassName` covers apps whose id differs from their namespace. */
  fun compiledIn(packageName: String, applicationClassName: String?): Boolean {
    val names = listOf("$packageName.BuildConfig", "${applicationClassName?.substringBeforeLast('.', "")}.BuildConfig")
    for (name in names.distinct()) {
      val value = try {
        Class.forName(name).getField(FLAG_FIELD).get(null) as? Boolean
      } catch (_: Throwable) {
        null
      }
      if (value != null) return value
    }
    return false
  }

  /** Pure resolver (inputs injected so the gate is unit-testable). Returns null when lab mode must stay off. */
  fun resolve(compiledIn: Boolean, overrides: LabOverrides? = null, host: String = DEFAULT_HOST): LabModeConfig? {
    if (!compiledIn) return null
    val requested = overrides?.sampleIntervalMs?.takeIf { it.isFinite() }?.toLong() ?: DEFAULT_LAB_INTERVAL_MS
    val names = overrides?.metrics?.map { it.trim() }
    val metrics = LabMetric.entries.filterTo(mutableSetOf()) { names == null || it.key in names }
    return LabModeConfig(host, clampLabInterval(requested), metrics)
  }

  fun clampNormalInterval(requestedMs: Long): Long = requestedMs.coerceAtLeast(NORMAL_INTERVAL_FLOOR_MS)

  fun clampLabInterval(ms: Long): Long = ms.coerceAtLeast(LAB_INTERVAL_FLOOR_MS)
}

/**
 * `/proc/self` readers for the lab sampler. Pure parsers are separate from the file reads so they can be tested.
 *
 * Cost (SM-S908E, measured in-app, hot loop): opening and reading `/proc/self/status` each tick 36 µs, re-reading it from a kept-open
 * descriptor 4 µs; `/proc/self/stat` 90 µs (the kernel sums every thread's times) vs `Process.getElapsedCpuTime()` 1 µs.
 */
internal object LabProc {
  /** A `/proc` file kept open: `read()` seeks to 0 and re-reads, which the kernel regenerates fresh each time. Single-threaded use. */
  class Reader(private val path: String) {
    private val buffer = ByteArray(8 * 1024)
    private var file: java.io.RandomAccessFile? = null

    /** The file's text, or null when unreadable (the descriptor is dropped and reopened on the next call). */
    fun read(): String? = try {
      val f = file ?: java.io.RandomAccessFile(path, "r").also { file = it }
      f.seek(0)
      var n = 0
      while (n < buffer.size) {
        val r = f.read(buffer, n, buffer.size - n)
        if (r <= 0) break
        n += r
      }
      String(buffer, 0, n, Charsets.US_ASCII)
    } catch (_: Throwable) {
      close()
      null
    }

    fun close() {
      try { file?.close() } catch (_: Throwable) {}
      file = null
    }
  }

  /** Process CPU time (user + system, all threads, including exited ones) in ms: `clock_gettime(CLOCK_PROCESS_CPUTIME_ID)`, no file read. */
  fun cpuMs(): Double = android.os.Process.getElapsedCpuTime().toDouble()

  /** `<Key>:  123 kB` from `/proc/self/status`, in kB; null when absent. */
  fun statusKb(status: String, key: String): Long? {
    var from = 0
    while (from < status.length) {
      var end = status.indexOf('\n', from)
      if (end < 0) end = status.length
      if (status.startsWith(key, from) && from + key.length < end && status[from + key.length] == ':') {
        val digits = status.substring(from + key.length + 1, end).trim().substringBefore(' ')
        return digits.toLongOrNull()
      }
      from = end + 1
    }
    return null
  }

  /**
   * Lab memory: RssAnon + VmSwap in bytes (the 0.1 decision), not PSS. VmSwap is absent on kernels without it, so it counts as 0;
   * a status without RssAnon yields null (no honest value).
   */
  fun memoryBytes(status: String): Long? {
    val anon = statusKb(status, "RssAnon") ?: return null
    val swap = statusKb(status, "VmSwap") ?: 0L
    return (anon + swap) * 1024L
  }
}
