package com.callstack.performanceanalytics

import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList

data class MetricSample(
  val type: String,
  val timestamp: Long,
  val metrics: Map<String, Double>,
  val dimensions: Map<String, String> = emptyMap(),
  val attributes: Map<String, Any?> = emptyMap()
)

data class DebugPayloadFile(
  val fileName: String,
  val content: String
)

data class DebugStoredPayloadFiles(
  val current: List<DebugPayloadFile>,
  val pending: List<DebugPayloadFile>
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
            if (sample.attributes.isNotEmpty()) {
              put("attributes", mapToJsonObject(sample.attributes))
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

  fun readStoredPayloadFilesForDebug(): DebugStoredPayloadFiles {
    return DebugStoredPayloadFiles(
      current = readDebugPayloadFiles(currentDir),
      pending = readDebugPayloadFiles(pendingDir)
    )
  }

  private fun sessionFileName(sessionId: String): String {
    return "session-$sessionId.json"
  }

  private fun readDebugPayloadFiles(directory: File): List<DebugPayloadFile> {
    return directory
      .listFiles { file -> file.isFile && file.extension == "json" }
      ?.sortedBy { it.name }
      ?.mapNotNull { file ->
        try {
          DebugPayloadFile(
            fileName = file.name,
            content = file.readText()
          )
        } catch (_: Throwable) {
          AnalyticsLogger.w("Failed to read debug payload file: ${file.absolutePath}")
          null
        }
      }
      .orEmpty()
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

      val attributesJson = sampleJson.optJSONObject("attributes")
      val attributes = jsonObjectToAnyMap(attributesJson)

      parsedSamples.add(
        MetricSample(
          type = sampleJson.optString("type", ""),
          timestamp = sampleJson.optLong("timestamp", 0L),
          metrics = metrics,
          dimensions = dimensions,
          attributes = attributes
        )
      )
    }

    return parsedSamples
  }

  private fun mapToJsonObject(map: Map<String, Any?>): JSONObject {
    val json = JSONObject()
    map.forEach { (key, value) ->
      json.put(key, anyToJsonValue(value))
    }
    return json
  }

  private fun anyToJsonValue(value: Any?): Any? {
    return when (value) {
      null -> JSONObject.NULL
      is Map<*, *> -> {
        val mapValue = mutableMapOf<String, Any?>()
        value.forEach { (rawKey, rawNestedValue) ->
          val key = rawKey?.toString() ?: return@forEach
          mapValue[key] = anyToJsonValue(rawNestedValue)
        }
        mapToJsonObject(mapValue)
      }
      is Iterable<*> -> {
        JSONArray().apply {
          value.forEach { nestedValue ->
            put(anyToJsonValue(nestedValue))
          }
        }
      }
      is Array<*> -> {
        JSONArray().apply {
          value.forEach { nestedValue ->
            put(anyToJsonValue(nestedValue))
          }
        }
      }
      else -> JSONObject.wrap(value)
    }
  }

  private fun jsonObjectToAnyMap(jsonObject: JSONObject?): Map<String, Any?> {
    if (jsonObject == null) {
      return emptyMap()
    }

    val result = mutableMapOf<String, Any?>()
    val keys = jsonObject.keys()
    while (keys.hasNext()) {
      val key = keys.next()
      result[key] = jsonValueToAny(jsonObject.opt(key))
    }
    return result
  }

  private fun jsonArrayToAnyList(jsonArray: JSONArray): List<Any?> {
    val values = mutableListOf<Any?>()
    for (index in 0 until jsonArray.length()) {
      values += jsonValueToAny(jsonArray.opt(index))
    }
    return values
  }

  private fun jsonValueToAny(value: Any?): Any? {
    return when (value) {
      null, JSONObject.NULL -> null
      is JSONObject -> jsonObjectToAnyMap(value)
      is JSONArray -> jsonArrayToAnyList(value)
      else -> value
    }
  }
}
