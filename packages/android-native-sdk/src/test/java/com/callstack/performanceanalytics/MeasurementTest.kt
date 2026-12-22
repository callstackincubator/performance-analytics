package com.callstack.performanceanalytics

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MeasurementTest {
  @Test
  fun touchTrackingRequiresOptIn() {
    val defaults = AnalyticsNativeConfig("https://example.com", "project")
    val optedIn = defaults.copy(enableTouchTracking = true)
    assertEquals(false, defaults.enableTouchTracking)
    assertEquals(true, optedIn.enableTouchTracking)
  }

  @Test
  fun labPreservesMetricsAndDimensionsWithTheSameName() {
    val entry = PerformanceEntry("react.render", "metric", 1.0, 0.0,
      mapOf("duration" to 2.5), mapOf("duration" to "short", "unit.duration" to "ms"))
    assertEquals(
      mapOf("metric.duration" to "2.5", "dimension.duration" to "short", "dimension.unit.duration" to "ms"),
      entry.labMetricDetail()
    )
  }

  @Test
  fun withdrawalClearsMarksAndRejectsRecordsUntilReenabled() {
    val duration = MetricValue(12.0, "ms")
    val metrics = mapOf("duration" to duration)
    ManualPerformanceEntries.setEnabled(true)
    try {
      CallstackPerformanceAnalytics.mark("start")
      val first = CallstackPerformanceAnalytics.record("first", metrics)
      assertTrue(first)
      ManualPerformanceEntries.setEnabled(false)
      val late = CallstackPerformanceAnalytics.record("late", metrics)
      assertFalse(late)
      ManualPerformanceEntries.setEnabled(true)
      val measured = ManualPerformanceEntries.measure("elapsed", "start", null)
      assertFalse(measured)
      val entries = ManualPerformanceEntries.drainAsSamples(1000)
      assertTrue(entries.isEmpty())
    } finally {
      ManualPerformanceEntries.setEnabled(false)
    }
  }

  @Test
  fun measurementKeepsItsOwnTimeAndRejectsInvalidFields() {
    val ready = MetricValue(420.5, "ms")
    val metrics = mapOf("readyMs" to ready)
    val dimensions = mapOf("source" to "push")
    ManualPerformanceEntries.setEnabled(true)
    val accepted = CallstackPerformanceAnalytics.record("chat.sync", metrics, dimensions, MetricOutcome.SUCCESS)
    assertTrue(accepted)
    val reserved = mapOf("unit.readyMs" to "s")
    val rejected = CallstackPerformanceAnalytics.record("bad", metrics, reserved)
    assertFalse(rejected)
    val invalid = MetricValue(Double.NaN, "count")
    val fields = mapOf("readyMs" to ready, "fetchedCount" to invalid)
    val partial = CallstackPerformanceAnalytics.record("bad", fields)
    assertFalse(partial)

    val later = System.currentTimeMillis() + 10000
    val entries = ManualPerformanceEntries.drainAsSamples(later)
    ManualPerformanceEntries.setEnabled(false)
    val sample = entries.single()
    assertEquals("performance", sample.type)
    assertEquals("metric", sample.dimensions["entryType"])
    assertEquals("chat.sync", sample.dimensions["entryName"])
    assertEquals("success", sample.dimensions["outcome"])
    assertEquals("ms", sample.dimensions["unit.readyMs"])
    assertEquals("push", sample.dimensions["source"])
    assertEquals(420.5, sample.metrics["readyMs"])
    val recorded = sample.metrics.getValue("performanceStartTimeMs").toLong()
    assertEquals(recorded, sample.timestamp)
    assertTrue(sample.timestamp < later)
  }
}
