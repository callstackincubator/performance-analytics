package com.margelo.analytics.nativecore

import android.content.Context
import androidx.work.Constraints
import androidx.work.BackoffPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.TimeUnit
import java.util.zip.GZIPOutputStream

private const val INPUT_API_TOKEN = "apiToken"

object BackgroundTransport {
  private const val WORK_NAME = "margelo-analytics-upload"
  private const val BACKOFF_BASE_SECONDS = 30L
  private const val ENDPOINT = "https://api.margelo.com/mobile-analytics/sessions"

  fun schedule(context: Context, apiToken: String?) {
    AnalyticsLogger.d("Scheduling background upload work.")
    val constraints = Constraints.Builder()
      .setRequiredNetworkType(NetworkType.CONNECTED)
      .build()

    val request = OneTimeWorkRequestBuilder<AnalyticsUploadWorker>()
      .setConstraints(constraints)
      .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, BACKOFF_BASE_SECONDS, TimeUnit.SECONDS)
      .setInputData(workDataOf(INPUT_API_TOKEN to apiToken))
      .build()

    WorkManager.getInstance(context)
      .enqueueUniqueWork(WORK_NAME, ExistingWorkPolicy.KEEP, request)
    AnalyticsLogger.i(
      "Background upload work enqueued: $WORK_NAME (backoff=exp, base=${BACKOFF_BASE_SECONDS}s)"
    )
  }

  fun uploadPending(dataStore: DataStore, apiToken: String?): Boolean {
    val payloadFiles = dataStore.pendingPayloadFiles()
    if (payloadFiles.isEmpty()) {
      AnalyticsLogger.d("No pending payload files to upload.")
      return true
    }

    payloadFiles.forEach { file ->
      AnalyticsLogger.d("Uploading payload file: ${file.name}")
      val payload = dataStore.readPayload(file) ?: return false
      if (!sendPayload(payload, apiToken)) {
        AnalyticsLogger.w("Upload failed for payload file: ${file.name}")
        return false
      }
      dataStore.deletePayload(file)
    }

    AnalyticsLogger.i("Uploaded ${payloadFiles.size} payload file(s).")
    return true
  }

  private fun sendPayload(payload: String, apiToken: String?): Boolean {
    return try {
      val connection = (URL(ENDPOINT).openConnection() as HttpURLConnection).apply {
        requestMethod = "POST"
        connectTimeout = 10_000
        readTimeout = 10_000
        doOutput = true
        setRequestProperty("Content-Type", "application/json")
        setRequestProperty("Content-Encoding", "gzip")
        if (!apiToken.isNullOrBlank()) {
          setRequestProperty("Authorization", "Bearer $apiToken")
        }
      }

      GZIPOutputStream(connection.outputStream).use { output ->
        output.write(payload.toByteArray(Charsets.UTF_8))
      }

      val code = connection.responseCode
      connection.disconnect()
      AnalyticsLogger.d("Upload HTTP status: $code")
      code in 200..299
    } catch (error: Throwable) {
      AnalyticsLogger.e("Upload request failed.", error)
      false
    }
  }
}

class AnalyticsUploadWorker(context: Context, workerParams: WorkerParameters) :
  Worker(context, workerParams) {

  override fun doWork(): Result {
    val apiToken = inputData.getString(INPUT_API_TOKEN)
    AnalyticsLogger.i("AnalyticsUploadWorker started. tokenPresent=${!apiToken.isNullOrBlank()}")
    val dataStore = DataStore(applicationContext.filesDir)
    return if (BackgroundTransport.uploadPending(dataStore, apiToken)) {
      AnalyticsLogger.i("AnalyticsUploadWorker succeeded.")
      Result.success()
    } else {
      AnalyticsLogger.w("AnalyticsUploadWorker will retry.")
      Result.retry()
    }
  }
}
