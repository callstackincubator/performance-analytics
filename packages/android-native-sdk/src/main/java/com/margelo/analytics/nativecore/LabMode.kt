package com.margelo.analytics.nativecore

import android.content.Context

/** Resolved lab-mode configuration. Exists only when the build opted in (see [LabMode.compiledIn]). */
internal data class LabModeConfig(
  /** Lab host origin (scheme + host + port); reached through `adb reverse`. */
  val host: String,
  val sampleIntervalMs: Long,
  /** Flush cadence when no measurement window is open. */
  val flushIntervalMs: Long = LabMode.DEFAULT_FLUSH_INTERVAL_MS
)

/** JS-side overrides (`AnalyticsConfig.lab`). Only honored when lab mode is enabled. */
internal data class LabOverrides(val sampleIntervalMs: Double?)

/**
 * Local-only "lab mode" gate (mirrors the iOS `LabMode`).
 *
 * Lab mode is on only if the app was built with the `PERFKIT_LAB` BuildConfig flag, which `perfkit-cli`'s
 * `perf.init.gradle` injects into the app's release build (`buildConfigField boolean PERFKIT_LAB = true`).
 * Anything else leaves the SDK exactly as in a normal build (10 s default, 1 s floor, no lab sink).
 *
 * The host is fixed: `perfkit-cli` runs `adb reverse tcp:[LAB_DEVICE_PORT] tcp:<sink port>`, so the app always dials
 * `127.0.0.1:[LAB_DEVICE_PORT]` and no launch argument is needed (a deep-link launch carries none).
 */
internal object LabMode {
  const val FLAG_FIELD = "PERFKIT_LAB"

  /** Device-side port of `adb reverse`; must match `ANDROID_LAB_PORT` in perfkit-cli. */
  const val LAB_DEVICE_PORT = 38917
  const val DEFAULT_HOST = "http://127.0.0.1:$LAB_DEVICE_PORT"

  const val DEFAULT_LAB_INTERVAL_MS = 100L
  const val LAB_INTERVAL_FLOOR_MS = 100L
  const val NORMAL_INTERVAL_FLOOR_MS = 1_000L
  const val DEFAULT_FLUSH_INTERVAL_MS = 250L
  const val MAX_HOLD_MS = 60_000L

  /**
   * True when the host app's `BuildConfig` carries `PERFKIT_LAB = true`. Read reflectively: the SDK ships as a prebuilt
   * AAR, so only the app's own BuildConfig can be switched per build. Absent class or field means off.
   */
  fun compiledIn(context: Context): Boolean {
    val pkg = context.packageName
    val names = listOf("$pkg.BuildConfig", "${context.applicationInfo.className?.substringBeforeLast('.', "")}.BuildConfig")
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
    return LabModeConfig(host = host, sampleIntervalMs = clampLabInterval(requested))
  }

  /** The clamp used by `AnalyticsNativeSdk.setup`: 1 s floor normally, 100 ms floor in lab mode. */
  fun clampSampleInterval(requestedMs: Long, lab: LabModeConfig?): Long =
    if (lab == null) requestedMs.coerceAtLeast(NORMAL_INTERVAL_FLOOR_MS) else clampLabInterval(requestedMs)

  fun clampLabInterval(ms: Long): Long = ms.coerceAtLeast(LAB_INTERVAL_FLOOR_MS)
}

/** `/proc/self` readers for the lab sampler. Pure parsers are separate from the file reads so they can be tested. */
internal object LabProc {
  private val buffer = ByteArray(8 * 1024)

  /** The file's text, read into a reused buffer (the sampler thread is the only caller). Null when unreadable. */
  fun read(path: String): String? = try {
    java.io.FileInputStream(path).use { input ->
      var n = 0
      while (n < buffer.size) {
        val r = input.read(buffer, n, buffer.size - n)
        if (r <= 0) break
        n += r
      }
      String(buffer, 0, n, Charsets.US_ASCII)
    }
  } catch (_: Throwable) {
    null
  }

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

  /** Cumulative utime + stime + cutime + cstime in clock ticks (the sum `cpuTotalTimeMs` uses); null when malformed. */
  fun cpuTicks(stat: String): Long? {
    val close = stat.lastIndexOf(')')
    if (close < 0 || close + 2 >= stat.length) return null
    val fields = stat.substring(close + 2).trim().split(' ')
    // after "pid (comm)": index 11 utime, 12 stime, 13 cutime, 14 cstime
    var total = 0L
    for (i in 11..14) total += fields.getOrNull(i)?.toLongOrNull() ?: return null
    return total
  }
}
