package com.callstack.performanceanalytics.touch

import android.app.Activity
import android.view.ViewGroup
import androidx.core.view.GestureDetectorCompat
import com.callstack.performanceanalytics.AnalyticsLogger

internal object TouchTracker {

  @Volatile
  var enabled = false
    private set

  fun enable() {
    enabled = true
    AnalyticsLogger.d("Touch tracking enabled.")
  }

  @Volatile
  var generation = 0L
    private set

  fun disable() {
    enabled = false
    generation++
    AnalyticsLogger.d("Touch tracking disabled.")
  }

  fun installOnActivity(activity: Activity) {
    if (!enabled) return

    val window = activity.window ?: return
    val currentCallback = window.callback ?: return

    if (currentCallback is TouchTrackingWindowCallback) return

    val decorView = window.decorView as? ViewGroup ?: return
    val gestureListener = TouchGestureListener { decorView }
    val gestureDetector = GestureDetectorCompat(activity, gestureListener).apply {
      setIsLongpressEnabled(false)
    }

    window.callback = TouchTrackingWindowCallback(currentCallback, gestureDetector, gestureListener)
    AnalyticsLogger.d("Touch tracking installed on activity: ${activity.javaClass.simpleName}")
  }
}
