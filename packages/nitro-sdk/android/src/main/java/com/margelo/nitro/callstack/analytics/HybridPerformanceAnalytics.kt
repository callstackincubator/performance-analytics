package com.margelo.nitro.callstack.analytics

import android.content.Context
import com.callstack.performanceanalytics.AnalyticsNativeConfig
import com.callstack.performanceanalytics.AnalyticsNativeSdk
import com.callstack.performanceanalytics.CallstackPerformanceAnalytics
import com.margelo.nitroui.runtime.NitroActivity
import com.margelo.nitroui.runtime.NitroActivityInitializer

class HybridPerformanceAnalytics : HybridPerformanceAnalyticsSpec() {
  override fun setup(host: String, apiKey: String, sampleIntervalMs: Double,
                     enableBackgroundSampling: Boolean, autoInjectFCP: Boolean, enableTouchTracking: Boolean) {
    val interval = sampleIntervalMs.toLong()
    val config = AnalyticsNativeConfig(
      host = host,
      apiKey = apiKey,
      sampleIntervalMs = interval,
      enableBackgroundSampling = enableBackgroundSampling,
      autoInjectFCP = autoInjectFCP,
      enableTouchTracking = enableTouchTracking
    )
    CallstackPerformanceAnalytics.setup(context, config)
  }

  override fun withdrawConsent() {
    CallstackPerformanceAnalytics.withdrawConsent(context)
  }

  override fun flushNow() {
    CallstackPerformanceAnalytics.flushNow(context)
  }

  companion object : HybridPerformanceAnalyticsSpec.Companion, NitroActivityInitializer {
    private lateinit var context: Context

    override fun onCreate(activity: NitroActivity) {
      if (::context.isInitialized) return
      context = activity.applicationContext
      if (!AnalyticsNativeSdk.labEnabled(context)) return

      // The lab streams locally and uses neither an ingest host nor credentials.
      CallstackPerformanceAnalytics.setup(context, AnalyticsNativeConfig(host = "", apiKey = ""))
    }

    override fun constructor() = HybridPerformanceAnalytics()
  }
}
