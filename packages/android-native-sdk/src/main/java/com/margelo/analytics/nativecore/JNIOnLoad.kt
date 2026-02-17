package com.margelo.analytics.nativecore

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
