import XCTest
@testable import CallstackPerformanceAnalytics

final class UploadHostTests: XCTestCase {
  func testOnlyDebugBuildsCanUploadOverHTTP() {
    let local = URL(string: "http://localhost:3000")!
    let remote = URL(string: "https://example.com/instance")!
    let releaseLocal = BackgroundTransport.allowsHost(local, debug: false)
    let debugLocal = BackgroundTransport.allowsHost(local, debug: true)
    let releaseRemote = BackgroundTransport.allowsHost(remote, debug: false)
    XCTAssertFalse(releaseLocal)
    XCTAssertTrue(debugLocal)
    XCTAssertTrue(releaseRemote)
    for value in ["https:missing", "https://user@host", "ftp://host", "https://host?q=x"] {
      let url = URL(string: value)!
      let allowed = BackgroundTransport.allowsHost(url, debug: true)
      XCTAssertFalse(allowed)
    }
  }
}
