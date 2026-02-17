package com.margeloanalyticssdk

import com.margelo.analytics.nativecore.HeapMetricsCallback
import com.margelo.analytics.nativecore.MetricSample
import com.margelo.analytics.nativecore.RuntimeMetricsProvider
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
}
