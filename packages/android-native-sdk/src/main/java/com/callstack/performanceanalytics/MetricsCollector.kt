package com.callstack.performanceanalytics

import android.app.ActivityManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.BatteryManager
import android.os.Build
import android.os.Debug
import android.os.PowerManager
import android.os.SystemClock
import android.system.Os
import android.system.OsConstants
import java.io.File

object MetricsCollector {
  private const val BYTES_PER_KB = 1024.0
  private const val CLOCK_TICKS_FALLBACK = 100.0
  private const val NANOSECONDS_PER_SECOND = 1_000_000_000.0
  private const val MILLISECONDS_PER_SECOND = 1_000.0
  private const val THERMAL_STATUS_UNKNOWN = -1
  private const val BATTERY_LEVEL_UNKNOWN_PERCENT = -1.0

  private var lastRealtimeNanos: Long = 0L
  private var lastTotalCpuTicks: Double = 0.0

  internal val clockTicksPerSecond: Double by lazy { readClockTicksPerSecond() }
  private val processorCount: Double by lazy {
    Runtime.getRuntime().availableProcessors().coerceAtLeast(1).toDouble()
  }

  fun collectMemory(context: Context): Map<String, Double> {
    val runtime = Runtime.getRuntime()
    val procMemoryInfo = Debug.MemoryInfo()
    Debug.getMemoryInfo(procMemoryInfo)

    val systemMemInfo = systemMemoryInfo(context)

    val usedHeapMemory = runtime.totalMemory() - runtime.freeMemory()
    val usedNativeMemory = Debug.getNativeHeapSize() - Debug.getNativeHeapFreeSize()

    val totalPssBytes = kbToBytes(procMemoryInfo.totalPss.toDouble())
    return mapOf(
      "processMemoryFootprintBytes" to totalPssBytes,
      "processPssBytes" to totalPssBytes,
      "processNativePssBytes" to kbToBytes(procMemoryInfo.nativePss.toDouble()),
      "processDalvikPssBytes" to kbToBytes(procMemoryInfo.dalvikPss.toDouble()),
      "processOtherPssBytes" to kbToBytes(procMemoryInfo.otherPss.toDouble()),
      "processPrivateDirtyBytes" to kbToBytes(procMemoryInfo.totalPrivateDirty.toDouble()),
      "processNativePrivateDirtyBytes" to kbToBytes(procMemoryInfo.nativePrivateDirty.toDouble()),
      "processDalvikPrivateDirtyBytes" to kbToBytes(procMemoryInfo.dalvikPrivateDirty.toDouble()),
      "processOtherPrivateDirtyBytes" to kbToBytes(procMemoryInfo.otherPrivateDirty.toDouble()),
      "processPrivateCleanBytes" to kbToBytes(procMemoryInfo.totalPrivateClean.toDouble()),
      "processSharedDirtyBytes" to kbToBytes(procMemoryInfo.totalSharedDirty.toDouble()),
      "processSharedCleanBytes" to kbToBytes(procMemoryInfo.totalSharedClean.toDouble()),
      "nativeHeapSizeBytes" to Debug.getNativeHeapSize().toDouble(),
      "nativeHeapAllocatedBytes" to Debug.getNativeHeapAllocatedSize().toDouble(),
      "nativeHeapFreeBytes" to Debug.getNativeHeapFreeSize().toDouble(),
      "heapUsedBytes" to usedHeapMemory.toDouble(),
      "nativeHeapUsedBytes" to usedNativeMemory.toDouble(),
      "systemAvailableMemoryBytes" to systemMemInfo.availMem.toDouble(),
      "systemTotalMemoryBytes" to systemMemInfo.totalMem.toDouble(),
      "systemLowMemoryFlag" to if (systemMemInfo.lowMemory) 1.0 else 0.0
    )
  }

  fun collectCpu(): Map<String, Double> {
    val statText = try {
      File("/proc/self/stat").readText()
    } catch (error: Throwable) {
      AnalyticsLogger.w("Failed to read /proc/self/stat.", error)
      ""
    }
    val cpuFields = parseProcSelfStat(statText)
    val nowRealtimeNanos = SystemClock.elapsedRealtimeNanos()
    val elapsedRealtimeNanos = if (lastRealtimeNanos == 0L) 0L else nowRealtimeNanos - lastRealtimeNanos
    val currentTotalCpuTicks = cpuFields.utime + cpuFields.stime + cpuFields.cutime + cpuFields.cstime
    val cpuTicksDelta =
      if (lastRealtimeNanos == 0L) 0.0 else (currentTotalCpuTicks - lastTotalCpuTicks).coerceAtLeast(0.0)

    lastRealtimeNanos = nowRealtimeNanos
    lastTotalCpuTicks = currentTotalCpuTicks

    val cpuUsagePercent = calculateCpuUsagePercent(cpuTicksDelta, elapsedRealtimeNanos)
    val cpuUserTimeMs = ticksToMilliseconds(cpuFields.utime)
    val cpuSystemTimeMs = ticksToMilliseconds(cpuFields.stime)
    val cpuChildrenUserTimeMs = ticksToMilliseconds(cpuFields.cutime)
    val cpuChildrenSystemTimeMs = ticksToMilliseconds(cpuFields.cstime)
    val cpuTotalTimeMs = cpuUserTimeMs + cpuSystemTimeMs + cpuChildrenUserTimeMs + cpuChildrenSystemTimeMs

    return mapOf(
      "cpuUserTimeMs" to cpuUserTimeMs,
      "cpuSystemTimeMs" to cpuSystemTimeMs,
      "cpuChildrenUserTimeMs" to cpuChildrenUserTimeMs,
      "cpuChildrenSystemTimeMs" to cpuChildrenSystemTimeMs,
      "cpuTotalTimeMs" to cpuTotalTimeMs,
      "cpuUsagePercent" to cpuUsagePercent,
      "threadCount" to cpuFields.numThreads
    )
  }

  fun collectThermal(context: Context): Map<String, Double> {
    val thermalStatus = currentThermalStatus(context) ?: THERMAL_STATUS_UNKNOWN
    return mapOf(
      "thermalStatusLevelCount" to thermalStatus.toDouble(),
      "thermalStatusAvailableFlag" to if (thermalStatus == THERMAL_STATUS_UNKNOWN) 0.0 else 1.0,
      "thermalThrottlingFlag" to if (thermalStatus >= PowerManager.THERMAL_STATUS_SEVERE) 1.0 else 0.0
    )
  }

  fun collectBattery(context: Context): Map<String, Double> {
    return readBatteryMetrics(context)
  }

  /** `PowerManager.THERMAL_STATUS_*` (0 none … 6 shutdown); null below API 29 or when unreadable. */
  internal fun currentThermalStatus(context: Context): Int? {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
      return null
    }

    return try {
      val powerManager = context.getSystemService(Context.POWER_SERVICE) as? PowerManager
      powerManager?.currentThermalStatus
    } catch (error: Throwable) {
      AnalyticsLogger.w("Failed to read current thermal status.", error)
      null
    }
  }

  /** The sticky `ACTION_BATTERY_CHANGED` broadcast (level, scale, status), or null when it cannot be read. */
  internal fun batteryIntent(context: Context): Intent? = try {
    context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
  } catch (error: Throwable) {
    AnalyticsLogger.w("Failed to read battery state.", error)
    null
  }

  /** Battery level as 0..1 from the broadcast's `EXTRA_LEVEL` / `EXTRA_SCALE`; null when the battery reports none (level < 0 or scale <= 0). */
  internal fun batteryFraction(level: Int, scale: Int): Double? =
    if (level < 0 || scale <= 0) null else (level.toDouble() / scale).coerceIn(0.0, 1.0)

  /** System-wide memory (`ActivityManager.getMemoryInfo`). */
  internal fun systemMemoryInfo(context: Context): ActivityManager.MemoryInfo {
    val info = ActivityManager.MemoryInfo()
    (context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager).getMemoryInfo(info)
    return info
  }

  private fun readBatteryMetrics(context: Context): Map<String, Double> {
    val intent = batteryIntent(context)
    val fraction = intent?.let {
      batteryFraction(it.getIntExtra(BatteryManager.EXTRA_LEVEL, -1), it.getIntExtra(BatteryManager.EXTRA_SCALE, -1))
    } ?: return mapOf(
      "batteryLevelPercent" to BATTERY_LEVEL_UNKNOWN_PERCENT,
      "batteryLevelAvailableFlag" to 0.0
    )

    val batteryLevelPercent = fraction * 100.0
    return mapOf(
      "batteryLevelPercent" to batteryLevelPercent,
      "batteryLevelAvailableFlag" to 1.0
    )
  }

  private fun parseProcSelfStat(statText: String): ProcSelfStatSnapshot {
    if (statText.isBlank()) {
      AnalyticsLogger.w("Empty /proc/self/stat contents.")
      return ProcSelfStatSnapshot()
    }

    val closingParenIndex = statText.lastIndexOf(')')
    if (closingParenIndex == -1 || closingParenIndex + 2 >= statText.length) {
      AnalyticsLogger.w("Unexpected /proc/self/stat format.")
      return ProcSelfStatSnapshot()
    }

    val fields = statText.substring(closingParenIndex + 2).trim().split(Regex("\\s+"))
    // /proc/[pid]/stat field mapping after removing "pid (comm)":
    // index 11 => utime (14th field), index 12 => stime (15th field)
    // index 13 => cutime (16th field), index 14 => cstime (17th field)
    // index 17 => num_threads (20th field)
    val utime = fields.getOrNull(11)?.toDoubleOrNull() ?: 0.0
    val stime = fields.getOrNull(12)?.toDoubleOrNull() ?: 0.0
    val cutime = fields.getOrNull(13)?.toDoubleOrNull() ?: 0.0
    val cstime = fields.getOrNull(14)?.toDoubleOrNull() ?: 0.0
    val numThreads = fields.getOrNull(17)?.toDoubleOrNull() ?: 0.0

    return ProcSelfStatSnapshot(
      utime = utime,
      stime = stime,
      cutime = cutime,
      cstime = cstime,
      numThreads = numThreads
    )
  }

  private fun calculateCpuUsagePercent(cpuTicksDelta: Double, elapsedRealtimeNanos: Long): Double {
    if (cpuTicksDelta <= 0.0 || elapsedRealtimeNanos <= 0L || clockTicksPerSecond <= 0.0) {
      return 0.0
    }

    val cpuSeconds = cpuTicksDelta / clockTicksPerSecond
    val elapsedSeconds = elapsedRealtimeNanos.toDouble() / NANOSECONDS_PER_SECOND
    if (elapsedSeconds <= 0.0 || processorCount <= 0.0) {
      return 0.0
    }

    return ((cpuSeconds / elapsedSeconds) / processorCount * 100.0).coerceIn(0.0, 100.0)
  }

  private fun ticksToMilliseconds(ticks: Double): Double {
    if (ticks <= 0.0 || clockTicksPerSecond <= 0.0) {
      return 0.0
    }
    return (ticks / clockTicksPerSecond) * MILLISECONDS_PER_SECOND
  }

  private fun kbToBytes(kb: Double): Double {
    return kb * BYTES_PER_KB
  }

  private fun readClockTicksPerSecond(): Double {
    return try {
      val ticks = Os.sysconf(OsConstants._SC_CLK_TCK).toDouble()
      if (ticks > 0.0) {
        ticks
      } else {
        CLOCK_TICKS_FALLBACK
      }
    } catch (error: Throwable) {
      AnalyticsLogger.w("Failed to resolve clock ticks per second. Falling back to default.", error)
      CLOCK_TICKS_FALLBACK
    }
  }

  private data class ProcSelfStatSnapshot(
    val utime: Double = 0.0,
    val stime: Double = 0.0,
    val cutime: Double = 0.0,
    val cstime: Double = 0.0,
    val numThreads: Double = 0.0
  )
}
