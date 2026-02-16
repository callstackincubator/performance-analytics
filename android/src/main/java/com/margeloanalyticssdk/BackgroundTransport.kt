package com.margeloanalyticssdk

import android.content.Context
import androidx.work.Constraints
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import java.net.HttpURLConnection
import java.net.URL

object BackgroundTransport {
  private const val WORK_NAME = "margelo-analytics-upload"
  private const val ENDPOINT = "https://api.margelo.com/mobile-analytics/sessions"

  fun schedule(context: Context) {
    val constraints = Constraints.Builder()
      .setRequiredNetworkType(NetworkType.CONNECTED)
      .build()

    val request = OneTimeWorkRequestBuilder<AnalyticsUploadWorker>()
      .setConstraints(constraints)
      .build()

    WorkManager.getInstance(context)
      .enqueueUniqueWork(WORK_NAME, ExistingWorkPolicy.REPLACE, request)
  }

  fun uploadPending(dataStore: DataStore, apiToken: String?): Boolean {
    val payloadFiles = dataStore.pendingPayloadFiles()
    if (payloadFiles.isEmpty()) {
      return true
    }

    payloadFiles.forEach { file ->
      val payload = dataStore.readPayload(file) ?: return false
      if (!sendPayload(payload, apiToken)) {
        return false
      }
      dataStore.deletePayload(file)
    }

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
        if (!apiToken.isNullOrBlank()) {
          setRequestProperty("Authorization", "Bearer $apiToken")
        }
      }

      connection.outputStream.use { output ->
        output.write(payload.toByteArray(Charsets.UTF_8))
      }

      val code = connection.responseCode
      connection.disconnect()
      code in 200..299
    } catch (_: Throwable) {
      false
    }
  }
}

class AnalyticsUploadWorker(context: Context, workerParams: WorkerParameters) :
  Worker(context, workerParams) {

  override fun doWork(): Result {
    return if (AnalyticsSDK.uploadPending(applicationContext)) {
      Result.success()
    } else {
      Result.retry()
    }
  }
}
