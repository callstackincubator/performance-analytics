package com.margeloanalyticssdk

import android.util.Log

object AnalyticsLogger {
  private const val TAG = "MargeloAnalyticsSdk"

  fun d(message: String) {
    if (BuildConfig.ANALYTICS_LOGGING_ENABLED) {
      Log.d(TAG, message)
    }
  }

  fun i(message: String) {
    if (BuildConfig.ANALYTICS_LOGGING_ENABLED) {
      Log.i(TAG, message)
    }
  }

  fun w(message: String, throwable: Throwable? = null) {
    if (BuildConfig.ANALYTICS_LOGGING_ENABLED) {
      Log.w(TAG, message, throwable)
    }
  }

  fun e(message: String, throwable: Throwable? = null) {
    if (BuildConfig.ANALYTICS_LOGGING_ENABLED) {
      Log.e(TAG, message, throwable)
    }
  }
}
