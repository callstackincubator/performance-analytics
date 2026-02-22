package com.margelo.analytics.nativecore

data class AnalyticsNativeConfig(
  val apiToken: String,
  val sampleIntervalMs: Long = 10_000L,
  val enableBackgroundSampling: Boolean = false,
  val autoInjectTTI: Boolean = true,
  val enableTouchTracking: Boolean = true
)
