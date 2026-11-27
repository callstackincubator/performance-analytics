package com.callstack.performanceanalytics

import android.content.Context
import android.view.View

class MeasurementView(context: Context) : View(context) {
  var onFirstDrawnFinished: ((timestampMs: Double) -> Unit)? = null

  init {
    FirstDrawDoneListener.registerForNextDraw(this) {
      val timestampMs = System.currentTimeMillis().toDouble()
      onFirstDrawnFinished?.invoke(timestampMs)
    }
  }
}
