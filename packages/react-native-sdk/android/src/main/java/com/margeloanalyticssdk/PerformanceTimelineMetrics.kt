package com.margeloanalyticssdk

import androidx.annotation.Keep
import com.facebook.proguard.annotations.DoNotStrip
import com.callstack.performanceanalytics.AnalyticsLogger
import com.callstack.performanceanalytics.MetricSample

@DoNotStrip
@Keep
object PerformanceTimelineMetrics {
  private const val TAG = "PerformanceTimelineMetrics"

  @Suppress("UNCHECKED_CAST")
  fun drainAsSamples(timestamp: Long): List<MetricSample> {
    val entries = try {
      nativeDrainEntries()
    } catch (error: Throwable) {
      AnalyticsLogger.e("$TAG nativeDrainEntries threw.", error)
      null
    } ?: emptyList()

    val samples = mutableListOf<MetricSample>()
    for (entry in entries) {
      val entryName = entry["name"] as? String ?: continue
      val entryType = entry["entryType"] as? String ?: continue
      val startTimeMs = (entry["startTimeMs"] as? Number)?.toDouble() ?: continue
      val durationMs = (entry["durationMs"] as? Number)?.toDouble() ?: 0.0
      if (isDevtoolsDetail(entry["detail"])) {
        continue
      }
      if (entryType == "event" && entryName.startsWith("touch")) {
        continue
      }

      val metrics = mutableMapOf(
        "performanceStartTimeMs" to startTimeMs,
        "performanceDurationMs" to durationMs
      )

      addNumericMetric(entry, metrics, "processingStartMs", "performanceProcessingStartTimeMs")
      addNumericMetric(entry, metrics, "processingEndMs", "performanceProcessingEndTimeMs")
      addNumericMetric(entry, metrics, "taskEndTimeMs", "performanceTaskEndTimeMs")
      addNumericMetric(entry, metrics, "interactionId", "performanceInteractionId")

      addNumericMetric(entry, metrics, "fetchStartMs", "performanceFetchStartTimeMs")
      addNumericMetric(entry, metrics, "requestStartMs", "performanceRequestStartTimeMs")
      addNumericMetric(entry, metrics, "connectStartMs", "performanceConnectStartTimeMs")
      addNumericMetric(entry, metrics, "connectEndMs", "performanceConnectEndTimeMs")
      addNumericMetric(entry, metrics, "responseStartMs", "performanceResponseStartTimeMs")
      addNumericMetric(entry, metrics, "responseEndMs", "performanceResponseEndTimeMs")
      addNumericMetric(entry, metrics, "responseStatusCode", "performanceResponseStatusCode")
      addNumericMetric(entry, metrics, "encodedBodySizeBytes", "performanceEncodedBodySizeBytes")
      addNumericMetric(entry, metrics, "decodedBodySizeBytes", "performanceDecodedBodySizeBytes")

      val dimensions = mutableMapOf(
        "entryType" to entryType,
        "entryName" to entryName
      )
      val attributes = mutableMapOf<String, Any?>()
      if (entry.containsKey("detail")) {
        val detail = entry["detail"]
        if (detail != null) {
          attributes["entryDetail"] = detail
        }
      }

      samples += MetricSample(
        type = "performance",
        timestamp = timestamp,
        metrics = metrics,
        dimensions = dimensions,
        attributes = attributes
      )
    }

    return samples
  }

  @Suppress("UNCHECKED_CAST")
  fun getStartupTimingMetrics(): Map<String, Double> {
    val rawMap = try {
      nativeGetStartupTiming()
    } catch (error: Throwable) {
      AnalyticsLogger.e("$TAG nativeGetStartupTiming threw.", error)
      null
    } ?: emptyMap()

    val metrics = mutableMapOf<String, Double>()
    for ((key, value) in rawMap) {
      val numericValue = (value as? Number)?.toDouble() ?: continue
      metrics[key] = numericValue
    }

    return metrics
  }

  private fun addNumericMetric(
    rawEntry: Map<String, Any?>,
    metrics: MutableMap<String, Double>,
    sourceKey: String,
    metricKey: String
  ) {
    val value = (rawEntry[sourceKey] as? Number)?.toDouble() ?: return
    metrics[metricKey] = value
  }

  private fun isDevtoolsDetail(rawDetail: Any?): Boolean {
    val detailMap = rawDetail as? Map<*, *> ?: return false
    return detailMap.keys.any { key -> key?.toString() == "devtools" }
  }

  private external fun nativeDrainEntries(): List<Map<String, Any?>>?

  private external fun nativeGetStartupTiming(): Map<String, Any?>?
}
