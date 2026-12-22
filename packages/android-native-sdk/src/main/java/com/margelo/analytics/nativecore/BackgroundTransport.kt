// WorkManager persists AnalyticsUploadWorker by its fully qualified class name.
package com.margelo.analytics.nativecore

import com.callstack.performanceanalytics.AnalyticsLogger
import com.callstack.performanceanalytics.AnalyticsNativeSdk
import com.callstack.performanceanalytics.DataStore
import com.callstack.performanceanalytics.LabMode
import android.content.Context
import android.content.pm.ApplicationInfo
import java.net.URI
import androidx.work.Constraints
import androidx.work.BackoffPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.TimeUnit
import java.util.zip.GZIPOutputStream

private const val INPUT_API_KEY = "apiKey"
private const val INPUT_HOST = "host"

object BackgroundTransport {
  private const val WORK_NAME = "margelo-analytics-upload"
  private const val BACKOFF_BASE_SECONDS = 30L

  internal fun allowsHost(host: String, appFlags: Int): Boolean {
    val uri = try {
      URI(host)
    } catch (error: java.net.URISyntaxException) {
      return false
    }
    if (uri.host.isNullOrBlank() || uri.userInfo != null || uri.query != null || uri.fragment != null) {
      return false
    }
    val debug = appFlags and ApplicationInfo.FLAG_DEBUGGABLE != 0
    return uri.scheme.equals("https", ignoreCase = true) ||
      (debug && uri.scheme.equals("http", ignoreCase = true))
  }

  fun schedule(context: Context, host: String?, apiKey: String?) {
    AnalyticsLogger.d("Scheduling background upload work.")
    val constraints = Constraints.Builder()
      .setRequiredNetworkType(NetworkType.CONNECTED)
      .build()

    val input = workDataOf(INPUT_HOST to host, INPUT_API_KEY to apiKey)
    val request = OneTimeWorkRequestBuilder<AnalyticsUploadWorker>()
      .setConstraints(constraints)
      .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, BACKOFF_BASE_SECONDS, TimeUnit.SECONDS)
      .setInputData(input)
      .build()

    WorkManager.getInstance(context)
      .enqueueUniqueWork(WORK_NAME, ExistingWorkPolicy.KEEP, request)
    AnalyticsLogger.i(
      "Background upload work enqueued: $WORK_NAME (backoff=exp, base=${BACKOFF_BASE_SECONDS}s)"
    )
  }

  private val connectionLock = Any()
  private var activeConnection: HttpURLConnection? = null

  internal fun cancelUploads(context: Context) {
    val connection = synchronized(connectionLock) { activeConnection }
    connection?.disconnect()
    val work = WorkManager.getInstance(context)
    work.cancelUniqueWork(WORK_NAME)
  }

  @Synchronized
  fun uploadPending(dataStore: DataStore, host: String?, apiKey: String?): Boolean {
    if (host.isNullOrBlank() || apiKey.isNullOrBlank()) {
      AnalyticsLogger.w("Upload requires a configured host and API key.")
      return false
    }
    val payloadFiles = dataStore.pendingPayloadFiles()
    if (payloadFiles.isEmpty()) {
      AnalyticsLogger.d("No pending payload files to upload.")
      return true
    }

    payloadFiles.forEach { file ->
      AnalyticsLogger.d("Uploading payload file: ${file.name}")
      val payload = dataStore.readPayload(file) ?: return false
      val fileName = file.nameWithoutExtension
      val chunkId = if (fileName.startsWith("chunk-")) fileName.removePrefix("chunk-") else null
      val sent = sendPayload(dataStore, payload, host, apiKey, chunkId)
      if (!sent) {
        AnalyticsLogger.w("Upload failed for payload file: ${file.name}")
        return false
      }
      dataStore.deletePayload(file)
    }

    AnalyticsLogger.i("Uploaded ${payloadFiles.size} payload file(s).")
    return true
  }

  private fun sendPayload(store: DataStore, payload: String, host: String, apiKey: String, chunkId: String?): Boolean {
    return try {
      val route = if (chunkId == null) "/api/v1/sessions" else "/api/v1/sessions/chunks"
      val endpoint = host.trimEnd('/') + route
      val url = URL(endpoint)
      val connection = (url.openConnection() as HttpURLConnection).apply {
        instanceFollowRedirects = false
        requestMethod = "POST"
        connectTimeout = 10_000
        readTimeout = 10_000
        doOutput = true
        setRequestProperty("Content-Type", "application/json")
        setRequestProperty("Content-Encoding", "gzip")
        setRequestProperty("x-api-key", apiKey)
      }

      try {
        synchronized(connectionLock) {
          if (store.discarded) return false
          activeConnection = connection
        }
        GZIPOutputStream(connection.outputStream).use { output ->
          val content = payload.toByteArray(Charsets.UTF_8)
          output.write(content)
        }
        val code = connection.responseCode
        if (code !in 200..299) return false
        if (chunkId == null) return true
        val body = connection.inputStream.bufferedReader().use { it.readText() }
        val acknowledgment = JSONObject(body)
        acknowledgment.optString("chunkId") == chunkId
      } finally {
        synchronized(connectionLock) { activeConnection = null }
        connection.disconnect()
      }
    } catch (error: Throwable) {
      AnalyticsLogger.e("Upload request failed.", error)
      false
    }
  }
}

class AnalyticsUploadWorker(context: Context, workerParams: WorkerParameters) :
  Worker(context, workerParams) {

  override fun doWork(): Result {
    // WorkManager may carry a request over from a previous non-lab install.
    if (LabMode.compiledIn(applicationContext)) return Result.success()
    val host = inputData.getString(INPUT_HOST)
    val apiKey = inputData.getString(INPUT_API_KEY)
    if (host.isNullOrBlank() || apiKey.isNullOrBlank()) {
      AnalyticsLogger.e("Background upload has no host or API key.")
      return Result.failure()
    }
    val allowed = BackgroundTransport.allowsHost(host, applicationContext.applicationInfo.flags)
    if (!allowed) return Result.failure()
    AnalyticsLogger.i("AnalyticsUploadWorker started. tokenPresent=${!apiKey.isNullOrBlank()}")
    // A worker restarted by Android must wait for the app's consent decision.
    // Setup drains pending files itself when collection is allowed again.
    val store = AnalyticsNativeSdk.activeStore(host, apiKey) ?: return Result.success()
    return if (BackgroundTransport.uploadPending(store, host, apiKey)) {
      AnalyticsLogger.i("AnalyticsUploadWorker succeeded.")
      Result.success()
    } else {
      AnalyticsLogger.w("AnalyticsUploadWorker will retry.")
      Result.retry()
    }
  }
}
