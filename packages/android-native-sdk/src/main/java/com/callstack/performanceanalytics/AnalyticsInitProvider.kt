package com.callstack.performanceanalytics

import android.app.Application
import android.content.ContentProvider
import android.content.ContentValues
import android.database.Cursor
import android.net.Uri

class AnalyticsInitProvider : ContentProvider() {
  override fun onCreate(): Boolean {
    val app = context?.applicationContext as? Application ?: return false
    AnalyticsLogger.i("AnalyticsInitProvider created.")
    AnalyticsNativeSdk.onEarlyInit(app, ProcessStart.nanos)
    app.registerActivityLifecycleCallbacks(AutoLifecycleCallbacks)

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
