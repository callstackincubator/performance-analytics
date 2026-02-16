package com.margeloanalyticssdk

import com.facebook.react.bridge.ReactApplicationContext

class MargeloAnalyticsSdkModule(reactContext: ReactApplicationContext) :
  NativeMargeloAnalyticsSdkSpec(reactContext) {

  override fun setup(
    apiToken: String,
    sampleIntervalMs: Double,
    enableBackgroundSampling: Boolean
  ) {
    AnalyticsSDK.setup(
      context = reactApplicationContext,
      apiToken = apiToken,
      sampleIntervalMs = sampleIntervalMs.toLong(),
      enableBackgroundSampling = enableBackgroundSampling
    )
  }

  override fun flushNow() {
    AnalyticsSDK.flushNow(reactApplicationContext)
  }

  companion object {
    const val NAME = NativeMargeloAnalyticsSdkSpec.NAME
  }
}
