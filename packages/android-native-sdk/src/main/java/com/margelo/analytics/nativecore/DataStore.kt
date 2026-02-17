package com.margelo.analytics.nativecore

import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList

data class MetricSample(
  val type: String,
  val timestamp: Long,
  val metrics: Map<String, Double>,
  val dimensions: Map<String, String> = emptyMap()
)

class DataStore(filesDir: File) {

  init {
    AnalyticsLogger.d("Initialized DataStore with currentDir=${filesDir.absolutePath}")
  }
  private val inMemorySamples = CopyOnWriteArrayList<MetricSample>()
  private val currentDir: File = File(filesDir, "margelo-analytics/current").apply {
    mkdirs()
  }
  private val pendingDir: File = File(filesDir, "margelo-analytics/pending").apply {
    mkdirs()
  }

  fun addSamples(samples: List<MetricSample>) {
    inMemorySamples.addAll(samples)
  }

  fun promoteStaleCurrentSessions(activeSessionId: String?): Int {
    val activeFileName = activeSessionId?.let { sessionFileName(it) }
    var movedFiles = 0
    currentDir.listFiles { file ->
      file.isFile && file.extension == "json" && file.name != activeFileName
    }?.forEach { file ->
      file.copyTo(File(pendingDir, file.name), overwrite = true)
      file.delete()
      movedFiles += 1
      AnalyticsLogger.d("Promoted completed session file to pending: ${file.name}")
    }
    return movedFiles
  }

  fun flushCurrentSessionToDisk(
    sessionId: String,
    device: JSONObject,
    sessionMetadata: JSONObject? = null
  ): File? {
    val samplesSnapshot = inMemorySamples.toList()
    if (samplesSnapshot.isEmpty()) {
      return null
    }

    val currentSessionFile = File(currentDir, sessionFileName(sessionId))
    val mergedSamples = readSamplesFromPayload(currentSessionFile).toMutableList()
    mergedSamples.addAll(samplesSnapshot)

    val payload = JSONObject().apply {
      put("sessionId", sessionId)
      put("device", device)
      if (sessionMetadata != null) {
        put("sessionMetadata", sessionMetadata)
      }
      put("samples", JSONArray().apply {
        mergedSamples.forEach { sample ->
          put(JSONObject().apply {
            put("type", sample.type)
            put("timestamp", sample.timestamp)
            put("metrics", JSONObject(sample.metrics))
            if (sample.dimensions.isNotEmpty()) {
              put("dimensions", JSONObject(sample.dimensions))
            }
          })
        }
      })
    }

    currentSessionFile.writeText(payload.toString())
    inMemorySamples.removeAll(samplesSnapshot)
    AnalyticsLogger.d(
      "Flushed ${samplesSnapshot.size} samples to ${currentSessionFile.name} (total ${mergedSamples.size})"
    )
    return currentSessionFile
  }

  fun pendingPayloadFiles(): List<File> {
    return pendingDir.listFiles { file -> file.isFile && file.extension == "json" }?.toList().orEmpty().also {
      AnalyticsLogger.d("Pending upload files: ${it.size}")
    }
  }

  fun readPayload(file: File): String? {
    return try {
      file.readText()
    } catch (_: Throwable) {
      AnalyticsLogger.w("Failed to read payload file: ${file.absolutePath}")
      null
    }
  }

  fun deletePayload(file: File) {
    file.delete()
    AnalyticsLogger.d("Deleted uploaded payload: ${file.name}")
  }

  private fun sessionFileName(sessionId: String): String {
    return "session-$sessionId.json"
  }

  private fun readSamplesFromPayload(file: File): List<MetricSample> {
    if (!file.exists()) {
      return emptyList()
    }

    val rawPayload = try {
      file.readText()
    } catch (_: Throwable) {
      return emptyList()
    }

    val payload = try {
      JSONObject(rawPayload)
    } catch (_: Throwable) {
      return emptyList()
    }

    val samples = payload.optJSONArray("samples") ?: return emptyList()
    val parsedSamples = mutableListOf<MetricSample>()

    for (index in 0 until samples.length()) {
      val sampleJson = samples.optJSONObject(index) ?: continue
      val metricsJson = sampleJson.optJSONObject("metrics") ?: JSONObject()
      val metrics = mutableMapOf<String, Double>()
      val keys = metricsJson.keys()
      while (keys.hasNext()) {
        val key = keys.next()
        metrics[key] = metricsJson.optDouble(key, 0.0)
      }

      val dimensionsJson = sampleJson.optJSONObject("dimensions") ?: JSONObject()
      val dimensions = mutableMapOf<String, String>()
      val dimensionKeys = dimensionsJson.keys()
      while (dimensionKeys.hasNext()) {
        val key = dimensionKeys.next()
        dimensions[key] = dimensionsJson.optString(key, "")
      }

      parsedSamples.add(
        MetricSample(
          type = sampleJson.optString("type", ""),
          timestamp = sampleJson.optLong("timestamp", 0L),
          metrics = metrics,
          dimensions = dimensions
        )
      )
    }

    return parsedSamples
  }
}
