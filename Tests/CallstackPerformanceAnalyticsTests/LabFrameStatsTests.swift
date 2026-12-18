import XCTest
@testable import CallstackPerformanceAnalytics

final class LabFrameStatsTests: XCTestCase {
  func testNoFramesGivesNoDetail() {
    var s = LabFrameStats()
    XCTAssertNil(s.takeDetail())
  }

  func testCountsLateFramesAndHitches() {
    var s = LabFrameStats()
    s.record(overrun: 0, hitch: 0)
    s.record(overrun: 0.004, hitch: 0.0083)
    s.record(overrun: 0.010, hitch: 0.0167)
    s.record(overrun: -0.002, hitch: 0)
    let d = s.takeDetail()
    XCTAssertEqual(d?["frames"], "4")
    XCTAssertEqual(d?["late"], "2")
    XCTAssertEqual(d?["hitchMs"], "25.000")
    XCTAssertEqual(d?["overrunMs"], "14.000")
    XCTAssertEqual(d?["worstOverrunMs"], "10.000")
  }

  func testTakeResetsTheCounters() {
    var s = LabFrameStats()
    s.record(overrun: 0.01, hitch: 0.01)
    _ = s.takeDetail()
    XCTAssertTrue(s.isEmpty)
    XCTAssertNil(s.takeDetail())
    s.record(overrun: 0, hitch: 0)
    XCTAssertEqual(s.takeDetail()?["late"], "0")
  }

  func testFramesEventNameIsStable() {
    XCTAssertEqual(LabSink.framesEvent, "app.frames")
  }
}
