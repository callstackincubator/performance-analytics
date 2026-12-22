import XCTest
@testable import CallstackPerformanceAnalytics

final class TouchTrackingTests: XCTestCase {
  @MainActor
  func testTouchCollectionCanBeDisabledAfterOptIn() {
    let tracker = TouchTracker.shared
    XCTAssertFalse(tracker.isEnabled)
    tracker.setEnabled(true)
    XCTAssertTrue(tracker.isEnabled)
    tracker.setEnabled(false)
    XCTAssertFalse(tracker.isEnabled)
  }
}
