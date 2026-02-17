package com.margeloanalyticssdk

import android.util.Log

object JNIOnLoad {
  private const val TAG = "MargeloAnalyticsSdk"
  @Volatile
  private var isInitialized = false

  @JvmStatic
  @Synchronized
  fun initializeNativeMargeloAnalyticsSdk() {
    if (isInitialized) {
      return
    }

    try {
      Log.i(TAG, "Loading MargeloAnalyticsSdk C++ library...")
      System.loadLibrary("margeloanalyticssdk")
      Log.i(TAG, "Successfully loaded MargeloAnalyticsSdk C++ library.")
      isInitialized = true
    } catch (error: Throwable) {
      Log.e(
        TAG,
        "Failed to load MargeloAnalyticsSdk C++ library.",
        error
      )
      throw error
    }
  }
}
