package com.margeloanalyticssdk

import android.util.Log

object AnalyticsLogger {
  private const val LEVEL_DEBUG = 0
  private const val LEVEL_INFO = 1
  private const val LEVEL_WARN = 2
  private const val LEVEL_ERROR = 3

  fun d(message: String) {
    log(LEVEL_DEBUG, message)
  }

  fun i(message: String) {
    log(LEVEL_INFO, message)
  }

  fun w(message: String, throwable: Throwable? = null) {
    log(LEVEL_WARN, message, throwable)
  }

  fun e(message: String, throwable: Throwable? = null) {
    log(LEVEL_ERROR, message, throwable)
  }

  private fun log(level: Int, message: String, throwable: Throwable? = null) {
    if (!BuildConfig.ANALYTICS_LOGGING_ENABLED) {
      return
    }

    JNIOnLoad.initializeNativeMargeloAnalyticsSdk()

    val fullMessage =
      if (throwable == null) {
        message
      } else {
        "$message\n${Log.getStackTraceString(throwable)}"
      }

    nativeLog(level, fullMessage)
  }

  private external fun nativeLog(level: Int, message: String)
}
