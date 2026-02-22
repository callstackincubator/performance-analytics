package com.margelo.analytics.nativecore

import android.content.Context
import android.view.View

typealias OnTTIMeasuredListener = (view: TTIMeasurementView, timestampMs: Double, ttiDurationMs: Double) -> Unit

class TTIMeasurementView(context: Context) : View(context) {
  private var measurementSent = false
  private var measurementListener: OnTTIMeasuredListener? = null

  var isAutoInjected: Boolean = false
  var ttiSource: String? = null

  fun setOnMeasurementListener(listener: OnTTIMeasuredListener) {
    measurementListener = listener
    registerDrawListener()
  }

  private fun registerDrawListener() {
    FirstDrawDoneListener.registerForNextDraw(this) {
      if (measurementSent) return@registerForNextDraw
      if (AnalyticsNativeSdk.ttiCaptured) return@registerForNextDraw
      measurementSent = true
      AnalyticsNativeSdk.markTTICaptured()

      val timestampMs = System.currentTimeMillis().toDouble()
      val ttiDurationMs = computeTTIDuration()
      val dimensions = ttiSource?.let { mapOf("ttiSource" to it) } ?: emptyMap()

      ManualPerformanceEntries.record(
        PerformanceEntry(
          name = "margelo.tti",
          entryType = "measure",
          startTimeMs = timestampMs,
          durationMs = ttiDurationMs ?: 0.0,
          dimensions = dimensions
        )
      )

      AnalyticsLogger.i(
        "TTI measured: timestampMs=$timestampMs ttiDurationMs=$ttiDurationMs"
      )

      measurementListener?.invoke(this, timestampMs, ttiDurationMs ?: -1.0)
    }
  }

  private fun computeTTIDuration(): Double? {
    val appStartInfo = AnalyticsNativeSdk.getAppStartInfo() ?: return null
    val durationMs = (System.nanoTime() - appStartInfo.startNanos) / 1_000_000.0
    return if (durationMs >= 0) durationMs else null
  }
}
