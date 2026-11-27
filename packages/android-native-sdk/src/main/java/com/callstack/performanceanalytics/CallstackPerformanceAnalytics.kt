package com.callstack.performanceanalytics

import android.app.Application
import android.content.Context

object CallstackPerformanceAnalytics {
  @JvmStatic
  fun setup(context: Context, config: AnalyticsNativeConfig) {
    AnalyticsNativeSdk.setup(context, config)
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

  @JvmStatic
  fun recordEntry(entry: PerformanceEntry) {
    AnalyticsNativeSdk.recordEntry(entry)
  }

  @JvmStatic
  fun setRuntimeMetricsProvider(provider: RuntimeMetricsProvider?) {
    AnalyticsNativeSdk.setRuntimeMetricsProvider(provider)
  }

  @JvmStatic
  fun handleEarlyInitialization(context: Context, appStartNanos: Long = System.nanoTime()) {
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
    AnalyticsNativeSdk.onEarlyInit(application, System.nanoTime())
    application.registerActivityLifecycleCallbacks(AutoLifecycleCallbacks)
  }
}
