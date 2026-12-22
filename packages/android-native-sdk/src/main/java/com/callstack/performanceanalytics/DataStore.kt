package com.callstack.performanceanalytics

import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.UUID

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
  private var chunkId = UUID.randomUUID().toString()
  private val inMemorySamples = mutableListOf<MetricSample>()
  private val currentDir: File = File(filesDir, "margelo-analytics/current").apply {
    mkdirs()
  }
  private val pendingDir: File = File(filesDir, "margelo-analytics/pending").apply {
    mkdirs()
  }

  @Volatile
  internal var discarded = false
    private set

  @Synchronized
  internal fun discard() {
    discarded = true
    inMemorySamples.clear()
    chunkId = UUID.randomUUID().toString()
    for (directory in listOf(currentDir, pendingDir)) {
      val files = directory.listFiles() ?: continue
      for (file in files) {
        if (file.isFile && !file.delete() && file.exists()) {
          AnalyticsLogger.e("Could not remove a queued analytics file.")
        }
      }
    }
  }

  @Synchronized
  fun addSamples(samples: List<MetricSample>) {
    if (!discarded) inMemorySamples.addAll(samples)
  }

  @Synchronized
  fun promoteStaleCurrentSessions(activeSessionId: String?): Int {
    val activeFile = "chunk-$chunkId.json"
    val files = currentDir.listFiles() ?: return 0
    var moved = 0
    for (file in files) {
      if (file.extension == "tmp") {
        file.delete()
        continue
      }
      if (!file.isFile || file.extension != "json") continue
      if (file.name == activeFile || file.name == "session-$activeSessionId.json") continue
      val pending = File(pendingDir, file.name)
      if (file.renameTo(pending)) moved++
    }
    return moved
  }

  // Checkpoints replace the active file until a single atomic rename hands it to the uploader.
  @JvmOverloads
  @Synchronized
  fun flushCurrentSessionToDisk(
    sessionId: String,
    device: JSONObject,
    sessionMetadata: JSONObject? = null,
    seal: Boolean = false
  ): File? {
    if (inMemorySamples.isEmpty()) return null
    val current = File(currentDir, "chunk-$chunkId.json")
    val temporary = File(currentDir, "chunk-$chunkId.tmp")
    try {
      val content = serializeChunk(sessionId, device, sessionMetadata)
      temporary.writeText(content)
      val written = temporary.renameTo(current)
      check(written) { "Failed to write checkpoint" }
      if (!seal) return current

      val pending = File(pendingDir, current.name)
      val moved = current.renameTo(pending)
      check(moved) { "Failed to seal chunk" }
      inMemorySamples.clear()
      chunkId = UUID.randomUUID().toString()
      return pending
    } catch (error: Exception) {
      temporary.delete()
      AnalyticsLogger.w("Failed to persist chunk $chunkId", error)
      return null
    }
  }

  private fun serializeChunk(sessionId: String, device: JSONObject, metadata: JSONObject?): String {
    val samples = JSONArray()
    for (sample in inMemorySamples) {
      val json = JSONObject()
      json.put("type", sample.type)
      json.put("timestamp", sample.timestamp)
      val metrics = JSONObject(sample.metrics)
      json.put("metrics", metrics)
      if (sample.dimensions.isNotEmpty()) {
        val dimensions = JSONObject(sample.dimensions)
        json.put("dimensions", dimensions)
      }
      if (sample.attributes.isNotEmpty()) {
        val attributes = mapToJsonObject(sample.attributes)
        json.put("attributes", attributes)
      }
      samples.put(json)
    }
    val payload = JSONObject()
    payload.put("sessionId", sessionId)
    payload.put("chunkId", chunkId)
    payload.put("device", device)
    payload.put("sessionMetadata", metadata)
    payload.put("samples", samples)
    return payload.toString()
  }

  fun pendingPayloadFiles(): List<File> {
    return pendingDir.listFiles { file -> file.isFile && file.extension == "json" }?.toList().orEmpty().also {
      AnalyticsLogger.d("Pending upload files: ${it.size}")
    }
  }

  fun readPayload(file: File): String? {
    return try {
      val content = file.readText()
      // Older SDKs may have queued ANDROID_ID before the upgrade.
      if (!content.contains("\"deviceId\"")) return content
      val payload = JSONObject(content)
      val device = payload.getJSONObject("device")
      device.remove("deviceId")
      payload.toString()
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
}
