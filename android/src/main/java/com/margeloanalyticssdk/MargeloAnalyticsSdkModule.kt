package com.margeloanalyticssdk

import com.facebook.react.bridge.ReactApplicationContext

class MargeloAnalyticsSdkModule(reactContext: ReactApplicationContext) :
  NativeMargeloAnalyticsSdkSpec(reactContext) {

  override fun multiply(a: Double, b: Double): Double {
    return a * b
  }

  companion object {
    const val NAME = NativeMargeloAnalyticsSdkSpec.NAME
  }
}
