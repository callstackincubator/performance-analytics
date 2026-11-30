import CallstackPerformanceAnalytics
import Darwin
import XCTest

final class ThreadBenchmarkTests: XCTestCase {
  func testWindowStaysOnItsOpeningThread() throws {
    var ownerID: UInt64 = 0
    let status = pthread_threadid_np(nil, &ownerID)
    XCTAssertEqual(status, 0)
    let owner = try ThreadBenchmark(name: "owner")
    let finished = expectation(description: "worker window ended")

    Thread.detachNewThread {
      defer { finished.fulfill() }
      do {
        XCTAssertThrowsError(try owner.end())
        var tid: UInt64 = 0
        let status = pthread_threadid_np(nil, &tid)
        XCTAssertEqual(status, 0)
        let worker = try ThreadBenchmark(name: "worker")
        let result = try worker.end()
        XCTAssertEqual(result.threadId, tid)
        XCTAssertFalse(result.countersAvailable)
        XCTAssertEqual(result.counterErrno, ENOTSUP)
      } catch {
        XCTFail(error.localizedDescription)
      }
    }

    wait(for: [finished], timeout: 5)
    let result = try owner.end()
    XCTAssertEqual(result.name, "owner")
    XCTAssertEqual(result.threadId, ownerID)
    XCTAssertGreaterThan(result.elapsedMs, 0)
    XCTAssertGreaterThan(result.threadCpuMs, 0)
    XCTAssertThrowsError(try owner.end())
  }
}
