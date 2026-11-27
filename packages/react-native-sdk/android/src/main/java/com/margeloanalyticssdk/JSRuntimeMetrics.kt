package com.margeloanalyticssdk

import androidx.annotation.Keep
import com.facebook.proguard.annotations.DoNotStrip
import com.callstack.performanceanalytics.AnalyticsLogger
import java.util.concurrent.Executor

@DoNotStrip
@Keep
object JSRuntimeMetrics {
  private const val TAG = "JSRuntimeMetrics"

  fun getHeapInfoAsync(executor: Executor, callback: HeapInfoCallback) {
    val wrappedCallback = HeapInfoCallback { heapInfo ->
      dispatchCallback(executor, callback, heapInfo)
    }

    try {
      nativeGetHeapInfoAsync(wrappedCallback)
    } catch (error: Throwable) {
      AnalyticsLogger.e("$TAG nativeGetHeapInfoAsync threw.", error)
      dispatchCallback(executor, callback, emptyMap())
    }
  }

  private fun dispatchCallback(
    executor: Executor,
    callback: HeapInfoCallback,
    heapInfo: Map<String, Double>
  ) {
    try {
      executor.execute { callback.onHeapInfo(heapInfo) }
    } catch (dispatchError: Throwable) {
      AnalyticsLogger.e("$TAG failed to dispatch callback on executor.", dispatchError)
      try {
        callback.onHeapInfo(heapInfo)
      } catch (callbackError: Throwable) {
        AnalyticsLogger.e("$TAG callback threw during direct invocation.", callbackError)
      }
    }
  }

  private external fun nativeGetHeapInfoAsync(callback: HeapInfoCallback)
}
