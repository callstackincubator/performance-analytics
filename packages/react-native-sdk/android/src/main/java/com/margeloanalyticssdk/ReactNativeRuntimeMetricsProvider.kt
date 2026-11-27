package com.margeloanalyticssdk

import com.facebook.react.modules.systeminfo.ReactNativeVersion
import com.callstack.performanceanalytics.HeapMetricsCallback
import com.callstack.performanceanalytics.MetricSample
import com.callstack.performanceanalytics.RuntimeMetricsProvider
import java.util.concurrent.Executor

object ReactNativeRuntimeMetricsProvider : RuntimeMetricsProvider {
  override fun getHeapInfoAsync(executor: Executor, callback: HeapMetricsCallback) {
    JSRuntimeMetrics.getHeapInfoAsync(executor, HeapInfoCallback { heapInfo ->
      callback.onHeapInfo(heapInfo)
    })
  }

  override fun drainPerformanceSamples(timestamp: Long): List<MetricSample> {
    return PerformanceTimelineMetrics.drainAsSamples(timestamp)
  }

  override fun startupTimingMetrics(): Map<String, Double> {
    return PerformanceTimelineMetrics.getStartupTimingMetrics()
  }

  override fun metadata(): Map<String, Any> {
    val version = ReactNativeVersion.VERSION
    val major = (version["major"] as? Number)?.toInt() ?: return emptyMap()
    val minor = (version["minor"] as? Number)?.toInt() ?: return emptyMap()
    val patch = (version["patch"] as? Number)?.toInt() ?: return emptyMap()
    val prerelease = version["prerelease"]?.toString()
    val stableVersion = "$major.$minor.$patch"
    val fullVersion =
      if (prerelease.isNullOrBlank()) {
        stableVersion
      } else {
        "$stableVersion-$prerelease"
      }

    return mapOf("reactNativeVersion" to fullVersion)
  }
}
