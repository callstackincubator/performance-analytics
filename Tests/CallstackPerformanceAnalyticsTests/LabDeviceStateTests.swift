import XCTest
@testable import CallstackPerformanceAnalytics

final class LabDeviceStateTests: XCTestCase {
  private func state(thermal: Int = 1, battery: Double? = 0.8, avail: Double? = 2e9) -> LabDeviceState {
    LabDeviceState(thermal: thermal, lowPower: false, batteryLevel: battery, batteryState: "unplugged", brightness: 0.4,
                   availableMemoryBytes: avail, physicalMemoryBytes: 8e9, maxFps: 120, network: "wifi",
                   reduceMotion: false, idleTimerDisabled: true)
  }

  func testThermalNamesMatchTheCliScale() {
    XCTAssertEqual((0...3).map(LabDeviceState.thermalName), ["nominal", "fair", "serious", "critical"])
    XCTAssertEqual(LabDeviceState.thermalName(-1), "unknown")
    XCTAssertEqual([.nominal, .fair, .serious, .critical].map(MetricsCollector.thermalLevel), [0, 1, 2, 3])
  }

  func testLabAndSessionSamplesShareTheThermalLevel() {
    let level = MetricsCollector.thermalLevel(ProcessInfo.processInfo.thermalState)
    XCTAssertEqual(MetricsCollector.collectThermal()["thermalStatusLevelCount"], Double(level))
  }

  func testLabAndSessionSamplesShareTheFootprintReading() throws {
    let lab = try XCTUnwrap(MetricsCollector.collectPhysFootprintBytes())
    let session = try XCTUnwrap(MetricsCollector.collectMemory()["processMemoryFootprintBytes"])
    XCTAssertGreaterThan(lab, 0)
    // two reads a moment apart: the same number up to what the process allocated in between
    XCTAssertEqual(lab, session, accuracy: 16 * 1024 * 1024)
  }

  func testWireCarriesEveryReadingAndTheCommandIdentity() {
    let w = state().wire(tm: 12.5, id: 7, tag: "before")
    XCTAssertEqual(w["id"] as? Int, 7)
    XCTAssertEqual(w["tag"] as? String, "before")
    XCTAssertEqual(w["tm"] as? Double, 12.5)
    XCTAssertEqual(w["thermal"] as? Int, 1)
    XCTAssertEqual(w["lowPower"] as? Bool, false)
    XCTAssertEqual(w["batteryLevel"] as? Double, 0.8)
    XCTAssertEqual(w["batteryState"] as? String, "unplugged")
    XCTAssertEqual(w["brightness"] as? Double, 0.4)
    XCTAssertEqual(w["availMemBytes"] as? Double, 2e9)
    XCTAssertEqual(w["physMemBytes"] as? Double, 8e9)
    XCTAssertEqual(w["maxFps"] as? Int, 120)
    XCTAssertEqual(w["network"] as? String, "wifi")
    XCTAssertEqual(w["reduceMotion"] as? Bool, false)
    XCTAssertEqual(w["idleTimerDisabled"] as? Bool, true)
    XCTAssertNotNil(try? JSONSerialization.data(withJSONObject: w), "must be valid JSON")
  }

  func testUnknownReadingsAreOmittedNotSentAsSentinels() {
    let w = state(battery: nil, avail: nil).wire(tm: 1, id: 1, tag: "after")
    XCTAssertNil(w["batteryLevel"])
    XCTAssertNil(w["availMemBytes"])
  }

  func testCollectReadsTheLiveDevice() {
    let s = LabDeviceState.collect(network: "wifi")
    XCTAssertEqual(s.thermal, MetricsCollector.thermalLevel(ProcessInfo.processInfo.thermalState))
    XCTAssertEqual(s.lowPower, ProcessInfo.processInfo.isLowPowerModeEnabled)
    XCTAssertEqual(s.physicalMemoryBytes, Double(ProcessInfo.processInfo.physicalMemory))
    XCTAssertEqual(s.network, "wifi")
  }
}
