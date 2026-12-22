@testable import CallstackPerformanceAnalytics
import XCTest

final class MeasurementTests: XCTestCase {
  func testLabPreservesMetricsAndDimensionsWithTheSameName() {
    let entry = MargeloAnalyticsPerformanceEntry(
      name: "react.render", entryType: "metric", startTimeMs: 1, durationMs: 0,
      metrics: ["duration": 2.5], dimensions: ["duration": "short", "unit.duration": "ms"]
    )
    XCTAssertEqual(entry.labMetricDetail(), [
      "metric.duration": "2.5", "dimension.duration": "short", "dimension.unit.duration": "ms"
    ])
  }

  func testWithdrawalClearsMarksAndRejectsRecordsUntilReenabled() {
    let queue = ManualPerformanceEntries.shared
    let sdk = CallstackPerformanceAnalytics.shared
    let duration = MetricValue(12, unit: "ms")
    queue.setEnabled(true)
    defer { queue.setEnabled(false) }
    sdk.mark("start")
    let first = sdk.record("first", metrics: ["duration": duration])
    XCTAssertTrue(first)
    queue.setEnabled(false)
    let late = sdk.record("late", metrics: ["duration": duration])
    XCTAssertFalse(late)
    queue.setEnabled(true)
    let measured = queue.measure(name: "elapsed", startMark: "start", endMark: nil)
    XCTAssertFalse(measured)
    let entries = queue.drainEntries()
    XCTAssertTrue(entries.isEmpty)
  }

  func testMeasurementKeepsItsOwnTimeAndRejectsInvalidFields() throws {
    ManualPerformanceEntries.shared.setEnabled(true)
    defer { ManualPerformanceEntries.shared.setEnabled(false) }
    let sdk = CallstackPerformanceAnalytics.shared
    let ready = MetricValue(420.5, unit: "ms")
    let accepted = sdk.record(
      "chat.sync", metrics: ["readyMs": ready],
      dimensions: ["source": "push"], outcome: .success
    )
    XCTAssertTrue(accepted)
    let reserved = sdk.record("bad", metrics: ["readyMs": ready], dimensions: ["unit.readyMs": "s"])
    XCTAssertFalse(reserved)
    let invalid = MetricValue(.nan, unit: "count")
    let partial = sdk.record("bad", metrics: ["readyMs": ready, "fetchedCount": invalid])
    XCTAssertFalse(partial)

    let entries = ManualPerformanceEntries.shared.drainEntries()
    XCTAssertEqual(entries.count, 1)
    let entry = try XCTUnwrap(entries.first)
    XCTAssertEqual(entry.entryType, "metric")
    XCTAssertEqual(entry.name, "chat.sync")
    XCTAssertEqual(entry.metrics["readyMs"]?.doubleValue, 420.5)
    XCTAssertEqual(entry.dimensions, ["unit.readyMs": "ms", "source": "push", "outcome": "success"])
    let recorded = Int64(entry.startTimeMs)
    let timestamp = entry.sampleTimestamp(drainedAt: recorded + 10000)
    XCTAssertEqual(timestamp, recorded)
  }
}
