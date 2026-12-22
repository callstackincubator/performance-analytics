import XCTest
@testable import CallstackPerformanceAnalytics

final class LabEventBufferTests: XCTestCase {
  private func names(_ events: [[String: Any]]) -> [String] { events.compactMap { $0["name"] as? String } }

  func testNothingIsLostUpToTheCapacity() {
    var b = LabEventBuffer(capacity: 2)
    b.append(["name": "a"], tm: 1)
    b.append(["name": "b"], tm: 2)
    let (events, lost) = b.takeAll()
    XCTAssertEqual(names(events), ["a", "b"])
    XCTAssertNil(lost)
  }

  func testOverflowDropsTheOldestAndReportsThemOnce() {
    var b = LabEventBuffer(capacity: 2)
    b.append(["name": "route"], tm: 10)
    b.append(["name": "late to arrive"], tm: 5)
    b.append(["name": "c"], tm: 11)
    b.append(["name": "d"], tm: 12)
    let (events, lost) = b.takeAll()
    XCTAssertEqual(names(events), ["c", "d"])
    XCTAssertEqual(lost, .init(count: 2, from: 5, to: 10))

    b.append(["name": "e"], tm: 13)
    let next = b.takeAll()
    XCTAssertEqual(names(next.events), ["e"])
    XCTAssertNil(next.lost)
  }

  func testABatchThatWasGivenUpIsReportedWithTheNextOne() {
    var b = LabEventBuffer(capacity: 2)
    for tm in 1...3 { b.append(["name": "e\(tm)"], tm: Double(tm)) }
    _ = b.takeAll()
    b.append(["name": "later"], tm: 9)
    b.batchLost()
    b.batchLost() // counted once
    let (events, lost) = b.takeAll()
    XCTAssertEqual(names(events), ["later"])
    XCTAssertEqual(lost, .init(count: 3, from: 1, to: 3))
    XCTAssertNil(b.takeAll().lost)
  }
}
