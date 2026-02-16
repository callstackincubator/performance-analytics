package com.margeloanalyticssdk

import android.app.Activity
import android.app.Application
import android.content.ContentProvider
import android.content.ContentValues
import android.database.Cursor
import android.net.Uri

class AnalyticsInitProvider : ContentProvider() {
  override fun onCreate(): Boolean {
    val app = context?.applicationContext as? Application ?: return false
    AnalyticsLogger.i("AnalyticsInitProvider created.")
    AnalyticsSDK.onEarlyInit(app, System.nanoTime())

    app.registerActivityLifecycleCallbacks(
      object : Application.ActivityLifecycleCallbacks {
        private var startedActivities = 0
        private var isChangingConfiguration = false

        override fun onActivityCreated(activity: Activity, savedInstanceState: android.os.Bundle?) = Unit

        override fun onActivityStarted(activity: Activity) {
          if (startedActivities == 0 && !isChangingConfiguration) {
            AnalyticsLogger.d("Lifecycle transition to foreground from ${activity.javaClass.simpleName}")
            AnalyticsSDK.onAppForeground()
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
            AnalyticsLogger.d("Lifecycle transition to background from ${activity.javaClass.simpleName}")
            AnalyticsSDK.onAppBackground()
          }
        }

        override fun onActivitySaveInstanceState(activity: Activity, outState: android.os.Bundle) = Unit

        override fun onActivityDestroyed(activity: Activity) = Unit
      }
    )

    AnalyticsLogger.d("ActivityLifecycleCallbacks registered for analytics.")
    return true
  }

  override fun query(
    uri: Uri,
    projection: Array<out String>?,
    selection: String?,
    selectionArgs: Array<out String>?,
    sortOrder: String?
  ): Cursor? = null

  override fun getType(uri: Uri): String? = null

  override fun insert(uri: Uri, values: ContentValues?): Uri? = null

  override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int = 0

  override fun update(
    uri: Uri,
    values: ContentValues?,
    selection: String?,
    selectionArgs: Array<out String>?
  ): Int = 0
}
