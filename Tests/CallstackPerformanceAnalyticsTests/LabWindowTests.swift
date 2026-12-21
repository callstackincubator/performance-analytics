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

  func testRetryWaitsForTheNextCloseAndPreservesOriginalBatch() {
    var window = LabWindow()
    let data = Data("first".utf8)
    window.close()
    XCTAssertEqual(window.takePost(), .samples)
    XCTAssertEqual(window.retryDelayMs(body: data), 100)
    XCTAssertNil(window.takePost())
    window.open(now: 0, maxMs: 1000)
    window.retryReady()
    XCTAssertNil(window.takePost())
    XCTAssertTrue(window.deferControl(ack: nil))
    XCTAssertFalse(window.deferControl(ack: 7))
    window.close()
    XCTAssertEqual(window.takePost(), .retry(data))
    _ = window.completePost()
    XCTAssertEqual(window.takePost(), .samples)
    XCTAssertTrue(window.completePost())
    XCTAssertEqual(window.takePost(), .ping)
  }

  func testRetryExhaustionSuppressesDrainUntilANewWindow() {
    var window = LabWindow()
    let data = Data("batch".utf8)
    window.open(now: 0, maxMs: 100)
    window.close()
    XCTAssertEqual(window.takePost(), .samples)
    for delay in [100, 200] {
      XCTAssertEqual(window.retryDelayMs(body: data), delay)
      window.retryReady()
      XCTAssertEqual(window.takePost(), .retry(data))
    }
    XCTAssertNil(window.retryDelayMs(body: data))
    window.close()
    XCTAssertNil(window.takePost())
    for _ in 0..<2 {
      window.periodicFlush()
      XCTAssertEqual(window.takePost(), .ping)
      XCTAssertTrue(window.completePost())
      XCTAssertNil(window.takePost())
    }
    window.open(now: 200, maxMs: 100)
    window.periodicFlush()
    XCTAssertNil(window.takePost())
    window.close()
    XCTAssertEqual(window.takePost(), .samples)
    XCTAssertEqual(window.retryDelayMs(body: data), 100)
  }

  func testIdleFlushCanLearnAnotherHoldAfterDrain() {
    var window = LabWindow()
    window.open(now: 0, maxMs: 100)
    window.close()
    for _ in 0..<(LabWindow.pingsPerGroup + 2) {
      XCTAssertNotNil(window.takePost())
      XCTAssertTrue(window.completePost())
    }
    XCTAssertNil(window.takePost())
    window.periodicFlush()
    XCTAssertEqual(window.takePost(), .samples)
    XCTAssertTrue(window.completePost())
    XCTAssertEqual(window.takePost(), .ping)
  }

  func testProtocolV2AlwaysSendsPairedCounters() throws {
    let filters: [[String]?] = [nil, ["cpu"], ["memory"], [], ["cpu", "memory"]]
    for metrics in filters {
      let config = try XCTUnwrap(LabMode.resolve(
        compiledIn: true, arguments: [], environment: [LabMode.hostKey: "http://localhost"],
        overrides: LabOverrides(sampleIntervalMs: nil, metrics: metrics)))
      let sample = config.sample(seq: 1, now: 0, cpu: { 12 }, memory: { 42 })
      XCTAssertEqual(sample["cpuMs"] as? Double, 12)
      XCTAssertEqual(sample["memBytes"] as? Double, 42)
    }
  }
}
