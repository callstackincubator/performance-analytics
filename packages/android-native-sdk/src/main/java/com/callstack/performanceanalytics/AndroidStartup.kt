package com.callstack.performanceanalytics

import android.os.Build
import dalvik.system.ApplicationRuntime
import org.json.JSONObject
import java.util.concurrent.TimeUnit

internal object AndroidStartup {
  fun metadata(runtimeMetadata: Map<String, Any>, firstInstallTimeMs: Long, appStartEpochMs: Long): JSONObject {
    val metadata = JSONObject(runtimeMetadata)
    if (firstInstallTimeMs > 0 && firstInstallTimeMs <= appStartEpochMs) {
      // An exact duration combined with the session timestamp would reveal the installation timestamp.
      val ageHours = TimeUnit.MILLISECONDS.toHours(appStartEpochMs - firstInstallTimeMs)
      metadata.put("appInstallAgeHours", ageHours)
    }
    val mode = compilationMode()
    metadata.put("artCompilationMode", mode)
    return metadata
  }

  /** ART reports the base APK loaded in this process, even if a later compilation is queued. */
  private fun compilationMode(): String? {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE) return null
    val info = ApplicationRuntime.getBaseApkOptimizationInfo()
    return compilationMode(info.isFullyCompiled, info.isOptimized, info.isVerified)
  }

  internal fun compilationMode(fullyCompiled: Boolean, optimized: Boolean, verified: Boolean): String =
    when {
      fullyCompiled -> "speed"
      optimized -> "speed-profile"
      verified -> "verify"
      else -> "unverified"
    }
}
