import XCTest
@testable import CallstackPerformanceAnalytics

final class PrivacyManifestTests: XCTestCase {
  func testManifestIsPackaged() throws {
    let path = Bundle.module.url(forResource: "PrivacyInfo", withExtension: "xcprivacy")
    let url = try XCTUnwrap(path)
    let data = try Data(contentsOf: url)
    let plist = try PropertyListSerialization.propertyList(from: data, format: nil)
    let manifest = try XCTUnwrap(plist as? [String: Any])
    let tracking = manifest["NSPrivacyTracking"] as? Bool
    XCTAssertEqual(tracking, false)
  }

  func testStartMarkSurvivesReactNativeNanosecondRounding() {
    var metrics: [String: Double] = [
      "performanceStartTimeMs": 9000,
      "performanceProcessingStartTimeMs": 8999,
    ]
    StartupTiming.makeProcessRelative(&metrics, origin: 9000.0000004)
    XCTAssertEqual(metrics["performanceStartTimeMs"], 0)
    XCTAssertNil(metrics["performanceProcessingStartTimeMs"])
  }

  func testMeasureFromZeroCannotSendUptimeAsDuration() {
    var metrics = ["performanceStartTimeMs": 0.0, "performanceDurationMs": 96000.0]
    StartupTiming.makeProcessRelative(&metrics, origin: 90000)
    XCTAssertTrue(metrics.isEmpty)
  }

  func testQueuedBootTimesAreRemovedWithoutChangingManualMetrics() throws {
    let temporary = FileManager.default.temporaryDirectory
    let name = UUID().uuidString
    let directory = temporary.appendingPathComponent(name)
    defer { try? FileManager.default.removeItem(at: directory) }
    let store = DataStore(directory: directory)
    let file = directory.appendingPathComponent("queued.json")
    let old = """
    {"device":{"deviceId":"vendor"},"samples":[
      {"type":"startup","metrics":{"reactNativeStartupStartTimeMs":90000,"appStartTimeMs":45}},
      {"type":"performance","metrics":{"performanceStartTimeMs":0,"performanceDurationMs":96000}},
      {"type":"performance","metrics":{"performanceStartTimeMs":1700000000000,"performanceDurationMs":7}}
    ]}
    """
    try old.write(to: file, atomically: true, encoding: .utf8)
    let body = store.readPayload(from: file)
    let data = try XCTUnwrap(body)
    let json = try JSONSerialization.jsonObject(with: data)
    let payload = try XCTUnwrap(json as? [String: Any])
    let samples = try XCTUnwrap(payload["samples"] as? [[String: Any]])
    let metrics = samples.compactMap { $0["metrics"] as? [String: Double] }
    XCTAssertEqual(metrics, [
      ["appStartTimeMs": 45],
      [:],
      ["performanceStartTimeMs": 1700000000000, "performanceDurationMs": 7]
    ])
  }

  func testTimelinePreservesIntervalsWithoutBootTime() {
    var metrics: [String: Double] = [
      "appStartTimeStartUptimeMs": 9000,
      "reactNativeStartupStartTimeMs": 9100,
      "performanceStartTimeMs": 9110,
      "performanceDurationMs": 4,
    ]
    StartupTiming.makeProcessRelative(&metrics, origin: 9000)
    XCTAssertEqual(metrics["appStartTimeStartUptimeMs"], 0)
    XCTAssertEqual(metrics["reactNativeStartupStartTimeMs"], 100)
    XCTAssertEqual(metrics["performanceStartTimeMs"], 110)
    XCTAssertEqual(metrics["performanceDurationMs"], 4)
    StartupTiming.makeProcessRelative(&metrics, origin: nil)
    XCTAssertTrue(metrics.isEmpty)
  }
}
