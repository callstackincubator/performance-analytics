package com.margelo.analytics.nativecore

import java.util.concurrent.Executor

fun interface HeapMetricsCallback {
  fun onHeapInfo(heapInfo: Map<String, Double>)
}

interface RuntimeMetricsProvider {
  fun getHeapInfoAsync(executor: Executor, callback: HeapMetricsCallback)

  fun drainPerformanceSamples(timestamp: Long): List<MetricSample>

  fun startupTimingMetrics(): Map<String, Double>
}

object NoopRuntimeMetricsProvider : RuntimeMetricsProvider {
  override fun getHeapInfoAsync(executor: Executor, callback: HeapMetricsCallback) {
    executor.execute { callback.onHeapInfo(emptyMap()) }
  }

  override fun drainPerformanceSamples(timestamp: Long): List<MetricSample> = emptyList()

  override fun startupTimingMetrics(): Map<String, Double> = emptyMap()
}
