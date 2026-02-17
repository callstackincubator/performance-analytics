package com.margeloanalyticssdk

import androidx.annotation.Keep
import com.facebook.proguard.annotations.DoNotStrip
import com.margelo.analytics.nativecore.AnalyticsLogger
import com.margelo.analytics.nativecore.MetricSample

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
      emptyList<Map<String, Any?>>()
    }

    val samples = mutableListOf<MetricSample>()
    for (entry in entries) {
      val entryName = entry["name"] as? String ?: continue
      val entryType = entry["entryType"] as? String ?: continue
      val startTimeMs = (entry["startTimeMs"] as? Number)?.toDouble() ?: continue
      val durationMs = (entry["durationMs"] as? Number)?.toDouble() ?: 0.0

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
      addStringDimension(entry, dimensions, "detailJson", "entryDetailJson")

      samples += MetricSample(
        type = "performance",
        timestamp = timestamp,
        metrics = metrics,
        dimensions = dimensions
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
      emptyMap<String, Any?>()
    }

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

  private fun addStringDimension(
    rawEntry: Map<String, Any?>,
    dimensions: MutableMap<String, String>,
    sourceKey: String,
    dimensionKey: String
  ) {
    val value = (rawEntry[sourceKey] as? String)?.takeIf { it.isNotBlank() } ?: return
    dimensions[dimensionKey] = value
  }

  private external fun nativeDrainEntries(): List<Map<String, Any?>>

  private external fun nativeGetStartupTiming(): Map<String, Any?>
}
