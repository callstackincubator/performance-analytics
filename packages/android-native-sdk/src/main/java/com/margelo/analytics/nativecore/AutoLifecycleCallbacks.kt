package com.margelo.analytics.nativecore

import android.app.Activity
import android.app.Application
import android.os.Bundle

internal object AutoLifecycleCallbacks : Application.ActivityLifecycleCallbacks {
  private var startedActivities = 0
  private var isChangingConfiguration = false

  override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) = Unit

  override fun onActivityStarted(activity: Activity) {
    if (startedActivities == 0 && !isChangingConfiguration) {
      AnalyticsNativeSdk.onAppForeground()
    }
    startedActivities += 1
    isChangingConfiguration = false
  }

  override fun onActivityResumed(activity: Activity) = Unit

  override fun onActivityPaused(activity: Activity) = Unit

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
