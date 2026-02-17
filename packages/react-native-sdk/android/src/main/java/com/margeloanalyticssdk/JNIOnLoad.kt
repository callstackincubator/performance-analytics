package com.margeloanalyticssdk

object JNIOnLoad {
  @Volatile
  private var isInitialized = false

  @JvmStatic
  @Synchronized
  fun initializeNativeMargeloAnalyticsSdk() {
    if (isInitialized) {
      return
    }

    System.loadLibrary("margeloanalyticssdk")
    isInitialized = true
  }
}
