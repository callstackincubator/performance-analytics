package com.callstack.performanceanalytics

import android.os.SystemClock
import java.io.FileInputStream

/**
 * When the kernel created this process, on the `System.nanoTime()` clock. The same instant the iOS SDK uses.
 *
 * `Process.getStartUptimeMillis()` is not that instant: Android sets it when it binds the app to the process, about 35 ms
 * later on an SM-G998B. The kernel counts in clock ticks, so the value is up to one tick (10 ms) early.
 */
internal object ProcessStart {
  private const val NANOS_PER_SECOND = 1_000_000_000L
  /** Between the `)` that ends the name and the start time. */
  private const val SPACES_BEFORE_START_TIME = 20
  private const val NAME_END = ')'.code.toByte()
  private const val SPACE = ' '.code.toByte()
  private const val ZERO = '0'.code.toByte()
  private const val NINE = '9'.code.toByte()

  /** 0 when `/proc/self/stat` cannot be read, which leaves the app start unknown. */
  val nanos: Long by lazy { read() }

  private fun read(): Long {
    val ticks = try {
      // One read is enough: the kernel returns the whole line at once, and it is a few hundred bytes.
      val stat = ByteArray(1024)
      val length = FileInputStream("/proc/self/stat").use { it.read(stat) }
      startTicks(stat, length)
    } catch (error: Exception) {
      AnalyticsLogger.w("Failed to read the process start time; startup timing is unavailable.", error)
      null
    } ?: return 0L
    return toNanoTime(ticks, MetricsCollector.clockTicksPerSecond, System.nanoTime(), SystemClock.elapsedRealtimeNanos())
  }

  /**
   * `starttime`, the 22nd field: clock ticks from boot to the creation of the process. The name in the 2nd field can hold spaces
   * and parentheses, hence the last `)`. This runs on the main thread at every app start, and works on the bytes because loading
   * Kotlin's string functions there costs more than the read itself.
   */
  fun startTicks(stat: ByteArray, length: Int): Long? {
    var at = length - 1
    while (at >= 0 && stat[at] != NAME_END) at--
    if (at < 0) return null
    var spaces = 0
    while (++at < length && spaces < SPACES_BEFORE_START_TIME) if (stat[at] == SPACE) spaces++

    val from = at
    var ticks = 0L
    while (at < length && stat[at] in ZERO..NINE) ticks = ticks * 10 + (stat[at++] - ZERO)
    return if (at == from || at == length || stat[at] != SPACE) null else ticks
  }

  /** Ticks count the time since boot with sleep included; `System.nanoTime()` leaves sleep out. The age of the process links the two. */
  fun toNanoTime(startTicks: Long, ticksPerSecond: Double, nowNanos: Long, nowSinceBootNanos: Long): Long {
    val startSinceBootNanos = (startTicks * (NANOS_PER_SECOND / ticksPerSecond)).toLong()
    return nowNanos - (nowSinceBootNanos - startSinceBootNanos)
  }
}
