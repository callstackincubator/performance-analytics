package com.margeloanalyticssdk

import androidx.annotation.Keep
import com.facebook.proguard.annotations.DoNotStrip

@DoNotStrip
@Keep
object JSRuntimeMetrics {
  fun getHeapInfo(): Map<String, Double> {
    return try {
      nativeGetHeapInfo()
    } catch (_: Throwable) {
      emptyMap()
    }
  }

  private external fun nativeGetHeapInfo(): HashMap<String, Double>
}
