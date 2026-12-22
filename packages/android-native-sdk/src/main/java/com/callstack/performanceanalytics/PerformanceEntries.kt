package com.callstack.performanceanalytics

data class MetricValue(val value: Double, val unit: String)

enum class MetricOutcome { SUCCESS, FAILURE }

data class PerformanceEntry(
  val name: String,
  val entryType: String,
  val startTimeMs: Double,
  val durationMs: Double,
  val metrics: Map<String, Double> = emptyMap(),
  val dimensions: Map<String, String> = emptyMap(),
  val attributes: Map<String, Any?> = emptyMap()
)

/** The lab wire format has a single string map. A metric and a dimension can share a key. */
internal fun PerformanceEntry.labMetricDetail(): Map<String, String> = buildMap(metrics.size + dimensions.size) {
  for ((key, value) in metrics) put("metric.$key", value.toString())
  for ((key, label) in dimensions) put("dimension.$key", label)
}

object ManualPerformanceEntries {
  private val lock = Any()
  private val marks = mutableMapOf<String, Double>()
  private val entries = mutableListOf<PerformanceEntry>()

  private var enabled = false

  fun setEnabled(value: Boolean) {
    synchronized(lock) {
      enabled = value
      if (!value) {
        marks.clear()
        entries.clear()
      }
    }
  }

  fun mark(name: String, atMs: Double = System.currentTimeMillis().toDouble()) {
    synchronized(lock) {
      if (enabled) marks[name] = atMs
    }
  }

  fun measure(name: String, startMark: String, endMark: String? = null): Boolean {
    synchronized(lock) {
      val start = marks[startMark] ?: return false
      val end = if (endMark.isNullOrBlank()) {
        System.currentTimeMillis().toDouble()
      } else {
        marks[endMark] ?: return false
      }

      entries += PerformanceEntry(
        name = name,
        entryType = "measure",
        startTimeMs = start,
        durationMs = (end - start).coerceAtLeast(0.0)
      )
      return true
    }
  }

  fun record(entry: PerformanceEntry) {
    enqueue(entry)
  }

  internal fun enqueue(entry: PerformanceEntry): Boolean = synchronized(lock) {
    if (!enabled) return false
    entries += entry
    true
  }

  fun drainAsSamples(timestamp: Long): List<MetricSample> {
    val snapshot = synchronized(lock) {
      if (entries.isEmpty()) {
        return emptyList()
      }
      val copy = entries.toList()
      entries.clear()
      copy
    }

    return snapshot.map { entry ->
      val metrics = entry.metrics.toMutableMap().apply {
        putIfAbsent("performanceStartTimeMs", entry.startTimeMs)
        putIfAbsent("performanceDurationMs", entry.durationMs)
      }

      val dimensions = entry.dimensions.toMutableMap().apply {
        putIfAbsent("entryType", entry.entryType)
        putIfAbsent("entryName", entry.name)
      }

      val sampleTime = if (entry.entryType == "metric") entry.startTimeMs.toLong() else timestamp
      MetricSample(
        type = "performance",
        timestamp = sampleTime,
        metrics = metrics,
        dimensions = dimensions,
        attributes = entry.attributes
      )
    }
  }
}
