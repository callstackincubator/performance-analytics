package com.margeloanalyticssdk

import android.app.ActivityManager
import android.content.Context
import android.os.Debug
import java.io.File

object MetricsCollector {
  fun collectMemory(context: Context): Map<String, Double> {
    val procMemoryInfo = Debug.MemoryInfo()
    Debug.getMemoryInfo(procMemoryInfo)

    val activityManager = context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
    val systemMemInfo = ActivityManager.MemoryInfo()
    activityManager.getMemoryInfo(systemMemInfo)

    return mapOf(
      "totalPss" to procMemoryInfo.totalPss.toDouble(),
      "nativePss" to procMemoryInfo.nativePss.toDouble(),
      "dalvikPss" to procMemoryInfo.dalvikPss.toDouble(),
      "otherPss" to procMemoryInfo.otherPss.toDouble(),
      "totalPrivateDirty" to procMemoryInfo.totalPrivateDirty.toDouble(),
      "nativePrivateDirty" to procMemoryInfo.nativePrivateDirty.toDouble(),
      "dalvikPrivateDirty" to procMemoryInfo.dalvikPrivateDirty.toDouble(),
      "otherPrivateDirty" to procMemoryInfo.otherPrivateDirty.toDouble(),
      "totalPrivateClean" to procMemoryInfo.totalPrivateClean.toDouble(),
      "totalSharedDirty" to procMemoryInfo.totalSharedDirty.toDouble(),
      "totalSharedClean" to procMemoryInfo.totalSharedClean.toDouble(),
      "nativeHeapSize" to Debug.getNativeHeapSize().toDouble(),
      "nativeHeapAllocated" to Debug.getNativeHeapAllocatedSize().toDouble(),
      "nativeHeapFree" to Debug.getNativeHeapFreeSize().toDouble(),
      "systemAvailMem" to systemMemInfo.availMem.toDouble(),
      "systemTotalMem" to systemMemInfo.totalMem.toDouble(),
      "systemLowMemory" to if (systemMemInfo.lowMemory) 1.0 else 0.0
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
    val threadCount = try {
      File("/proc/self/task").list()?.size?.toDouble() ?: 0.0
    } catch (error: Throwable) {
      AnalyticsLogger.w("Failed to read /proc/self/task thread count.", error)
      0.0
    }

    return mapOf(
      "cpuUtime" to cpuFields.first,
      "cpuStime" to cpuFields.second,
      "threadCount" to threadCount
    )
  }

  private fun parseProcSelfStat(statText: String): Pair<Double, Double> {
    if (statText.isBlank()) {
      AnalyticsLogger.w("Empty /proc/self/stat contents.")
      return 0.0 to 0.0
    }

    val closingParenIndex = statText.lastIndexOf(')')
    if (closingParenIndex == -1 || closingParenIndex + 2 >= statText.length) {
      AnalyticsLogger.w("Unexpected /proc/self/stat format.")
      return 0.0 to 0.0
    }

    val fields = statText.substring(closingParenIndex + 2).trim().split(Regex("\\s+"))
    // /proc/[pid]/stat field mapping after removing "pid (comm)":
    // index 11 => utime (14th field), index 12 => stime (15th field)
    val utime = fields.getOrNull(11)?.toDoubleOrNull() ?: 0.0
    val stime = fields.getOrNull(12)?.toDoubleOrNull() ?: 0.0
    return utime to stime
  }
}
