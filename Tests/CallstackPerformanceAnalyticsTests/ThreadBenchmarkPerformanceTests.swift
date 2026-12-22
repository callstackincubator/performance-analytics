import CryptoKit
import Darwin
import XCTest

final class ThreadBenchmarkPerformanceTests: XCTestCase {
  func testSHA256OnCallingThread() throws {
    let input = Data(repeating: 0, count: 8 * 1024 * 1024)
    var metrics: [XCTMetric] = [XCTClockMetric()]
    if !isVirtualMachine { metrics.append(XCTCPUMetric(limitingToCurrentThread: true)) }
    var digest: SHA256.Digest?

    measure(metrics: metrics) {
      digest = SHA256.hash(data: input)
    }

    let hash = try XCTUnwrap(digest)
    let bytes = Data(hash)
    let checksum = bytes.base64EncodedString()
    XCTAssertEqual(checksum, "La6x82CVtEsxhBCz9Oi12Yncx7sCPRQmxJLasKMFPnQ=")
  }

  /// A virtual Mac (GitHub's runners) has no instruction counter. `XCTCPUMetric` reads 0 there and fails the test with an exception.
  private var isVirtualMachine: Bool {
    var present: Int32 = 0
    var size = MemoryLayout<Int32>.size
    return sysctlbyname("kern.hv_vmm_present", &present, &size, nil, 0) == 0 && present == 1
  }
}
