package com.margeloanalyticssdk

import androidx.annotation.Keep
import com.facebook.proguard.annotations.DoNotStrip

@DoNotStrip
@Keep
fun interface HeapInfoCallback {
  @DoNotStrip
  fun onHeapInfo(heapInfo: Map<String, Double>)
}
