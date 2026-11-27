package com.callstack.performanceanalytics

import android.app.ActivityManager
import android.content.Context
import android.os.Build
import android.provider.Settings
import org.json.JSONObject
import java.util.Locale

object DeviceInfo {
  fun collect(context: Context): JSONObject {
    val activityManager = context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
    val memInfo = ActivityManager.MemoryInfo()
    activityManager.getMemoryInfo(memInfo)

    val totalMemory = memInfo.totalMem
    val cpuCores = Runtime.getRuntime().availableProcessors()
    val displayMetrics = context.resources.displayMetrics
    val packageInfo = context.packageManager.getPackageInfo(context.packageName, 0)
    val versionName = packageInfo.versionName ?: packageVersionCodeString(packageInfo)
    val deviceBrand =
      Build.BRAND?.takeIf { it.isNotBlank() }
        ?: Build.MANUFACTURER?.takeIf { it.isNotBlank() }
        ?: "unknown"

    return JSONObject().apply {
      put(
        "deviceId",
        Settings.Secure.getString(context.contentResolver, Settings.Secure.ANDROID_ID) ?: "unknown"
      )
      put("deviceBrand", deviceBrand)
      put("deviceModel", Build.MODEL ?: "unknown")
      put("osName", "android")
      put("osVersion", Build.VERSION.RELEASE ?: "unknown")
      put("appVersion", versionName)
      put("cpuCores", cpuCores)
      put("totalMemory", totalMemory)
      put("screenWidth", displayMetrics.widthPixels)
      put("screenHeight", displayMetrics.heightPixels)
      put("screenScale", displayMetrics.density.toDouble())
      put("locale", Locale.getDefault().toString())
      put("memoryClass", deriveMemoryClass(totalMemory))
      put("performanceClass", derivePerformanceClass(cpuCores, totalMemory))
    }
  }

  private fun packageVersionCodeString(packageInfo: android.content.pm.PackageInfo): String {
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      packageInfo.longVersionCode.toString()
    } else {
      @Suppress("DEPRECATION")
      packageInfo.versionCode.toString()
    }
  }

  private fun deriveMemoryClass(totalMemoryBytes: Long): String {
    val gb = totalMemoryBytes / (1024L * 1024L * 1024L)
    return when {
      gb <= 2 -> "low"
      gb <= 4 -> "mid"
      else -> "high"
    }
  }

  private fun derivePerformanceClass(cpuCores: Int, totalMemoryBytes: Long): String {
    val gb = totalMemoryBytes / (1024L * 1024L * 1024L)
    return when {
      cpuCores <= 4 || gb <= 2 -> "low"
      cpuCores <= 6 || gb <= 4 -> "mid"
      else -> "high"
    }
  }
}
