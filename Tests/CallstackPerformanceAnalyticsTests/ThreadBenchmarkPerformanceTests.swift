import CryptoKit
import XCTest

final class ThreadBenchmarkPerformanceTests: XCTestCase {
  func testSHA256OnCallingThread() throws {
    let input = Data(repeating: 0, count: 8 * 1024 * 1024)
    let cpu = XCTCPUMetric(limitingToCurrentThread: true)
    let clock = XCTClockMetric()
    var digest: SHA256.Digest?

    measure(metrics: [cpu, clock]) {
      digest = SHA256.hash(data: input)
    }

    let hash = try XCTUnwrap(digest)
    let bytes = Data(hash)
    let checksum = bytes.base64EncodedString()
    XCTAssertEqual(checksum, "La6x82CVtEsxhBCz9Oi12Yncx7sCPRQmxJLasKMFPnQ=")
  }
}
