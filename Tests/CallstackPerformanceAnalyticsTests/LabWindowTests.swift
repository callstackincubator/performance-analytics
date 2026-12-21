import XCTest
@testable import CallstackPerformanceAnalytics

final class LabWindowTests: XCTestCase {
  func testSlowHostDoesNotQueuePeriodicBatches() {
    var window = LabWindow()
    window.periodicFlush()
    XCTAssertEqual(window.takePost(), .samples)
    for _ in 0..<1000 {
      window.periodicFlush()
      XCTAssertNil(window.takePost())
    }
    XCTAssertTrue(window.completePost())
    XCTAssertEqual(window.takePost(), .ping)
    XCTAssertTrue(window.completePost())
    XCTAssertNil(window.takePost())
  }

  func testReopeningDuringAPingSuppressesTheOldBurstAndDrain() {
    var window = LabWindow()
    window.open(now: 0, maxMs: 500)
    window.close()
    XCTAssertEqual(window.takePost(), .samples)
    XCTAssertTrue(window.completePost())
    XCTAssertEqual(window.takePost(), .ping)
    window.open(now: 10, maxMs: 500)
    XCTAssertFalse(window.completePost())
    window.periodicFlush()
    XCTAssertNil(window.takePost())
    XCTAssertFalse(window.expired(now: 509))
    XCTAssertTrue(window.expired(now: 510))
    window.close()
    XCTAssertEqual(window.takePost(), .samples)
    XCTAssertTrue(window.completePost())
    for _ in 0..<5 {
      XCTAssertEqual(window.takePost(), .ping)
      XCTAssertTrue(window.completePost())
    }
    XCTAssertEqual(window.takePost(), .drain)
    XCTAssertTrue(window.completePost())
    XCTAssertNil(window.takePost())
  }

  func testCloseWaitsForOutstandingPostAndCapsTheHold() {
    var window = LabWindow()
    window.periodicFlush()
    XCTAssertEqual(window.takePost(), .samples)
    window.open(now: 5, maxMs: 90_000)
    XCTAssertTrue(window.expired(now: 60_005))
    window.close()
    XCTAssertNil(window.takePost())
    XCTAssertFalse(window.completePost())
    XCTAssertEqual(window.takePost(), .samples)
  }

  func testHostCloseAfterExpiryUsesThePendingDrain() {
    var window = LabWindow()
    XCTAssertEqual(window.open(now: 0, maxMs: .nan), 0)
    XCTAssertTrue(window.expired(now: 0))
    window.close()
    XCTAssertEqual(window.takePost(), .samples)
    window.close()
    XCTAssertTrue(window.completePost())
    XCTAssertEqual(window.takePost(), .ping)
  }

  func testDisabledCollectorsAreNeverCalled() throws {
    var config = try XCTUnwrap(LabMode.resolve(compiledIn: true, arguments: [],
                                              environment: [LabMode.hostKey: "http://localhost"]))
    config.metrics = [.cpu]
    let cpu = config.sample(seq: 1, now: 0, cpu: { 12 }, memory: { XCTFail("memory read"); return nil })
    XCTAssertEqual(cpu["cpuMs"] as? Double, 12)
    XCTAssertNil(cpu["memBytes"])
    config.metrics = [.memory]
    let memory = config.sample(seq: 2, now: 0, cpu: { XCTFail("cpu read"); return nil }, memory: { 42 })
    XCTAssertEqual(memory["memBytes"] as? Double, 42)
    XCTAssertNil(memory["cpuMs"])
  }
}
