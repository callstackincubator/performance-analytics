package com.callstack.performanceanalytics

import android.app.Activity
import android.app.Application
import android.os.Bundle
import com.callstack.performanceanalytics.touch.TouchTracker
import java.lang.ref.WeakReference

internal object AutoLifecycleCallbacks : Application.ActivityLifecycleCallbacks {
  val resumedActivities = mutableSetOf<Activity>()
  private var startedActivities = 0
  private var isChangingConfiguration = false
  private var didCaptureFirstActivityCreated = false

  var currentActivity: WeakReference<Activity>? = null
    private set

  override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) {
    currentActivity = WeakReference(activity)
    if (!didCaptureFirstActivityCreated) {
      didCaptureFirstActivityCreated = true
      AnalyticsNativeSdk.onFirstActivityCreated(System.nanoTime(), activity.javaClass.name)
    }
  }

  override fun onActivityStarted(activity: Activity) {
    if (startedActivities == 0 && !isChangingConfiguration) {
      AnalyticsNativeSdk.onAppForeground()
    }
    startedActivities += 1
    isChangingConfiguration = false
  }

  override fun onActivityResumed(activity: Activity) {
    currentActivity = WeakReference(activity)
    resumedActivities.add(activity)
    FrameCollector.attach(activity.window)
    TouchTracker.installOnActivity(activity)
  }

  override fun onActivityPaused(activity: Activity) {
    resumedActivities.remove(activity)
    FrameCollector.detach(activity.window)
  }

  override fun onActivityStopped(activity: Activity) {
    isChangingConfiguration = activity.isChangingConfigurations
    startedActivities -= 1
    if (startedActivities <= 0 && !isChangingConfiguration) {
      startedActivities = 0
      AnalyticsNativeSdk.onAppBackground()
    }
  }

  override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) = Unit

  override fun onActivityDestroyed(activity: Activity) = Unit
}
