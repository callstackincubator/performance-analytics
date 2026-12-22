package com.callstack.performanceanalytics

import android.app.Application
import android.content.Context

object CallstackPerformanceAnalytics {
  @JvmStatic
  fun setup(context: Context, config: AnalyticsNativeConfig) {
    AnalyticsNativeSdk.setup(context, config)
  }

  @JvmStatic
  fun withdrawConsent(context: Context) {
    AnalyticsNativeSdk.withdrawConsent(context)
  }

  @JvmStatic
  fun flushNow(context: Context? = null) {
    AnalyticsNativeSdk.flushNow(context)
  }

  @JvmStatic
  fun readStoredPayloadFilesForDebug(context: Context? = null): DebugStoredPayloadFiles {
    return AnalyticsNativeSdk.readStoredPayloadFilesForDebug(context)
  }

  @JvmStatic
  fun mark(name: String, atMs: Double? = null) {
    AnalyticsNativeSdk.mark(name, atMs)
  }

  @JvmStatic
  fun markFrameScope(screen: String, phase: String, from: String, transition: String) {
    AnalyticsNativeSdk.markFrameScope(screen, phase, from, transition)
  }

  @JvmStatic
  fun finishFrameTransition(transition: String, outcome: String) {
    AnalyticsNativeSdk.finishFrameTransition(transition, outcome)
  }

  @JvmStatic
  fun measure(name: String, startMark: String, endMark: String? = null): Boolean {
    return AnalyticsNativeSdk.measure(name, startMark, endMark)
  }

  /** Returns false without queuing an event if any field is invalid. */
  @JvmStatic
  fun record(
    name: String,
    metrics: Map<String, MetricValue>,
    dimensions: Map<String, String> = emptyMap(),
    outcome: MetricOutcome? = null
  ): Boolean {
    if (name.isBlank() || metrics.isEmpty()) return false
    for (key in dimensions.keys) {
      if (key.isBlank() || key == "entryName" || key == "entryType" ||
          key == "outcome" || key.startsWith("unit.")) return false
    }

    val values = mutableMapOf<String, Double>()
    val labels = dimensions.toMutableMap()
    for ((key, metric) in metrics) {
      if (key.isBlank() || key == "performanceStartTimeMs" || key == "performanceDurationMs") return false
      if (!metric.value.isFinite() || metric.unit.isBlank()) return false
      values[key] = metric.value
      labels["unit.$key"] = metric.unit
    }
    if (outcome != null) labels["outcome"] = outcome.name.lowercase()

    val timestampMs = System.currentTimeMillis().toDouble()
    val entry = PerformanceEntry(name, "metric", timestampMs, 0.0, values, labels)
    return AnalyticsNativeSdk.enqueueEntry(entry)
  }

  @JvmStatic
  fun recordEntry(entry: PerformanceEntry) {
    AnalyticsNativeSdk.recordEntry(entry)
  }

  @JvmStatic
  fun setRuntimeMetricsProvider(provider: RuntimeMetricsProvider?) {
    AnalyticsNativeSdk.setRuntimeMetricsProvider(provider)
  }

  @JvmStatic
  fun handleEarlyInitialization(context: Context, appStartNanos: Long = ProcessStart.nanos) {
    AnalyticsNativeSdk.onEarlyInit(context, appStartNanos)
  }

  @JvmStatic
  fun handleDidBecomeActive() {
    AnalyticsNativeSdk.onAppForeground()
  }

  @JvmStatic
  fun handleDidEnterBackground() {
    AnalyticsNativeSdk.onAppBackground()
  }

  @JvmStatic
  fun installAutomaticLifecycleCallbacks(application: Application) {
    AnalyticsNativeSdk.onEarlyInit(application, ProcessStart.nanos)
    application.registerActivityLifecycleCallbacks(AutoLifecycleCallbacks)
  }
}
