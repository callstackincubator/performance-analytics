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
    window.close()
    XCTAssertEqual(window.takePost(), .retry(data))
    _ = window.completePost()
    XCTAssertEqual(window.takePost(), .samples)
    XCTAssertTrue(window.completePost())
    XCTAssertEqual(window.takePost(), .ping)
  }

  func testExhaustedRetryFromPreviousWindowPreservesNewDrain() {
    var window = LabWindow()
    let data = Data("old".utf8)
    window.close()
    XCTAssertEqual(window.takePost(), .samples)
    XCTAssertEqual(window.retryDelayMs(body: data), 100)
    window.open(now: 0, maxMs: 1000)
    window.retryReady()
    window.close()
    XCTAssertEqual(window.takePost(), .retry(data))
    XCTAssertEqual(window.retryDelayMs(body: data), 200)
    window.retryReady()
    XCTAssertEqual(window.takePost(), .retry(data))
    XCTAssertNil(window.retryDelayMs(body: data))
    XCTAssertEqual(window.takePost(), .samples)
    _ = window.completePost()
    for _ in 0..<LabWindow.pingsPerGroup {
      XCTAssertEqual(window.takePost(), .ping)
      _ = window.completePost()
    }
    XCTAssertEqual(window.takePost(), .drain)
    window.close() // A late close still belongs to the same window.
    XCTAssertTrue(window.completePost())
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
    // samples keep flowing between windows, but the failed window never acknowledges a drain
    for _ in 0..<2 {
      window.periodicFlush()
      XCTAssertEqual(window.takePost(), .samples)
      XCTAssertTrue(window.completePost())
      XCTAssertEqual(window.takePost(), .ping)
      XCTAssertTrue(window.completePost())
      XCTAssertNil(window.takePost())
      window.close()
      XCTAssertNil(window.takePost())
    }
    window.open(now: 200, maxMs: 100)
    window.periodicFlush()
    XCTAssertNil(window.takePost())
    window.close()
    XCTAssertEqual(window.takePost(), .samples)
    XCTAssertEqual(window.retryDelayMs(body: data), 100)
  }

  func testControlPollReportsTheLimitsTheRetriesReallyHave() {
    var window = LabWindow()
    window.close()
    _ = window.takePost()
    // what a batch goes through when every attempt takes the full 5 s
    var total = 5000
    while let delay = window.retryDelayMs(body: Data("batch".utf8)) { total += delay + 5000 }
    XCTAssertEqual(LabWindow.deliveryMs(postTimeoutMs: 5000), total)
    func query(_ ack: Int?) -> [String] { LabSink.controlQuery(ack: ack).map { "\($0.name)=\($0.value ?? "")" } }
    XCTAssertEqual(query(nil), ["reconnectMs=10000", "deliveryMs=\(total)"])
    XCTAssertEqual(query(3), ["reconnectMs=10000", "deliveryMs=\(total)", "ack=3"])
  }

  func testIdleFlushResumesAfterDrain() {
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
    let config = try XCTUnwrap(LabMode.resolve(
      compiledIn: true, arguments: [], environment: [LabMode.hostKey: "http://localhost"]))
    let sample = config.sample(seq: 1, now: 0, cpu: { 12 }, memory: { 42 })
    XCTAssertEqual(sample["cpuMs"] as? Double, 12)
    XCTAssertEqual(sample["memBytes"] as? Double, 42)
  }
}
