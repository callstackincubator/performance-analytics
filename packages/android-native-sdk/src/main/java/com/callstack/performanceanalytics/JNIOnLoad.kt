package com.callstack.performanceanalytics

object JNIOnLoad {
  @Volatile
  private var isInitialized = false

  @JvmStatic
  @Synchronized
  fun initializeNativeMargeloAnalyticsSdk() {
    if (isInitialized) {
      return
    }

    System.loadLibrary("margeloanalyticsnative")
    isInitialized = true
  }
}
