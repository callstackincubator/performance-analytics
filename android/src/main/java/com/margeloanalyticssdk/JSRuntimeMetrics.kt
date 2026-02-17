package com.margeloanalyticssdk

import androidx.annotation.Keep
import com.facebook.proguard.annotations.DoNotStrip
import java.util.concurrent.Executor

@DoNotStrip
@Keep
object JSRuntimeMetrics {
  fun getHeapInfoAsync(executor: Executor, callback: HeapInfoCallback) {
    val wrappedCallback = HeapInfoCallback { heapInfo ->
      try {
        executor.execute { callback.onHeapInfo(heapInfo) }
      } catch (_: Throwable) {
        callback.onHeapInfo(heapInfo)
      }
    }

    try {
      nativeGetHeapInfoAsync(wrappedCallback)
    } catch (_: Throwable) {
      try {
        executor.execute { callback.onHeapInfo(emptyMap()) }
      } catch (_: Throwable) {
        callback.onHeapInfo(emptyMap())
      }
    }
  }

  private external fun nativeGetHeapInfoAsync(callback: HeapInfoCallback)
}
