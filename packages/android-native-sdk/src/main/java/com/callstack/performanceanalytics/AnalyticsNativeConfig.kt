package com.callstack.performanceanalytics

data class AnalyticsNativeConfig(
  val host: String,
  val apiKey: String,
  val sampleIntervalMs: Long = 10_000L,
  val enableBackgroundSampling: Boolean = false,
  val autoInjectFCP: Boolean = true,
  val enableTouchTracking: Boolean = false
)
