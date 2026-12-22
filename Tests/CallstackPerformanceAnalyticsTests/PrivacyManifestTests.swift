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
    XCTAssertEqual(metrics, ["performanceDurationMs": 4])
  }
}
