#if os(iOS)
import UIKit

final class TouchTracker {
  static let shared = TouchTracker()

  private var isInstalled = false
  private(set) var isEnabled = false

  /// Per-touch tracking state keyed by touch hash to support multitouch.
  private var touchStartPoints: [ObjectIdentifier: CGPoint] = [:]

  // Scroll coalescing: rapid consecutive scroll gestures are merged into
  // a single "scroll" event. A 500ms debounce window is used — if no new
  // scroll arrives within that window, the coalesced event is emitted.
  private static let scrollCoalesceInterval: TimeInterval = 0.5
  private var coalescedScrollWorkItem: DispatchWorkItem?
  private var coalescedDirection: String?
  private var coalescedViewInfo: TouchedViewInfo?

  // Scroll deduplication: suppress a scroll event if the same view +
  // same direction was already emitted less than 5 seconds ago.
  private static let scrollDedupInterval: TimeInterval = 5.0
  private var lastScrollViewId: String?
  private var lastScrollDirection: String?
  private var lastScrollTime: TimeInterval = 0

  private init() {}

  func setEnabled(_ enabled: Bool) {
    isEnabled = enabled
    guard enabled else {
      coalescedScrollWorkItem?.cancel()
      coalescedScrollWorkItem = nil
      coalescedViewInfo = nil
      coalescedDirection = nil
      touchStartPoints.removeAll()
      lastScrollViewId = nil
      return
    }
    guard !isInstalled else { return }
    isInstalled = true
    swizzleSendEvent()
  }

  private func swizzleSendEvent() {
    let originalSelector = #selector(UIWindow.sendEvent(_:))
    let swizzledSelector = #selector(UIWindow.margelo_analytics_sendEvent(_:))

    guard let originalMethod = class_getInstanceMethod(UIWindow.self, originalSelector),
          let swizzledMethod = class_getInstanceMethod(UIWindow.self, swizzledSelector) else {
      AnalyticsLogger.w("Touch tracking: failed to swizzle UIWindow.sendEvent")
      return
    }

    method_exchangeImplementations(originalMethod, swizzledMethod)
    AnalyticsLogger.i("Touch tracking installed via UIWindow.sendEvent swizzle.")
  }

  // MARK: - Touch event processing

  func handleTouchEvent(_ event: UIEvent) {
    guard isEnabled, event.type == .touches, let allTouches = event.allTouches else { return }

    for touch in allTouches {
      let touchId = ObjectIdentifier(touch)

      switch touch.phase {
      case .began:
        touchStartPoints[touchId] = touch.location(in: touch.window)

      case .ended:
        guard let view = touch.view else {
          touchStartPoints.removeValue(forKey: touchId)
          break
        }

        let endPoint = touch.location(in: touch.window)
        let startPoint = touchStartPoints.removeValue(forKey: touchId) ?? endPoint
        let gestureInfo = classifyGesture(start: startPoint, end: endPoint)

        if gestureInfo.type == "tap" {
          // Flush any pending coalesced scroll before recording the tap
          // so that event ordering is preserved.
          flushPendingScroll()

          let viewInfo = TouchViewIdentifier.identify(view)
          recordTouch(gestureType: "tap", viewInfo: viewInfo, direction: nil)
        } else {
          // Scroll gesture — attribute to scrollable container and coalesce.
          let targetView = TouchViewIdentifier.findScrollableParent(view) ?? view
          let viewInfo = TouchViewIdentifier.identify(targetView)
          scheduleCoalescedScroll(viewInfo: viewInfo, direction: gestureInfo.direction)
        }

      case .cancelled:
        touchStartPoints.removeValue(forKey: touchId)

      default:
        break
      }
    }
  }

  // MARK: - Scroll coalescing

  /// Schedule (or re-schedule) a coalesced scroll event emission.
  /// Each call resets the 500ms timer and updates the direction/view.
  private func scheduleCoalescedScroll(viewInfo: TouchedViewInfo, direction: String?) {
    coalescedScrollWorkItem?.cancel()
    coalescedDirection = direction
    coalescedViewInfo = viewInfo

    let workItem = DispatchWorkItem { [weak self] in
      guard let self,
            let info = self.coalescedViewInfo else { return }
      let dir = self.coalescedDirection

      // Clear coalesced state
      self.coalescedDirection = nil
      self.coalescedViewInfo = nil
      self.coalescedScrollWorkItem = nil

      self.recordTouch(gestureType: "scroll", viewInfo: info, direction: dir)
    }
    coalescedScrollWorkItem = workItem
    DispatchQueue.main.asyncAfter(
      deadline: .now() + Self.scrollCoalesceInterval,
      execute: workItem
    )
  }

  /// Immediately emit any pending coalesced scroll event.
  private func flushPendingScroll() {
    guard let workItem = coalescedScrollWorkItem else { return }
    workItem.cancel()
    // Manually emit now
    if let info = coalescedViewInfo {
      let dir = coalescedDirection
      coalescedDirection = nil
      coalescedViewInfo = nil
      coalescedScrollWorkItem = nil
      recordTouch(gestureType: "scroll", viewInfo: info, direction: dir)
    }
  }

  // MARK: - Gesture classification

  private struct GestureInfo {
    let type: String
    let direction: String?
  }

  private func classifyGesture(start: CGPoint, end: CGPoint) -> GestureInfo {
    let dx = end.x - start.x
    let dy = end.y - start.y
    let distance = sqrt(dx * dx + dy * dy)

    if distance < 10 {
      return GestureInfo(type: "tap", direction: nil)
    }

    let direction: String
    if abs(dx) > abs(dy) {
      direction = dx > 0 ? "right" : "left"
    } else {
      direction = dy > 0 ? "down" : "up"
    }

    // No swipe/scroll distinction — all non-tap gestures are "scroll".
    return GestureInfo(type: "scroll", direction: direction)
  }

  // MARK: - Recording

  private func recordTouch(gestureType: String, viewInfo: TouchedViewInfo, direction: String?) {
    let now = Date().timeIntervalSince1970

    // Scroll deduplication: if the same view, same direction, and less than
    // 5s since the last recorded scroll → skip this event.
    if gestureType == "scroll" {
      if viewInfo.identifier == lastScrollViewId,
         direction == lastScrollDirection,
         (now - lastScrollTime) < Self.scrollDedupInterval {
        AnalyticsLogger.d(
          "Touch deduped: scroll on \(viewInfo.identifier) direction=\(direction ?? "nil") " +
          "(last \(Int((now - lastScrollTime) * 1000))ms ago)"
        )
        return
      }
      // Update last-scroll state for future dedup checks
      lastScrollViewId = viewInfo.identifier
      lastScrollDirection = direction
      lastScrollTime = now
    }

    let nowMs = now * 1000
    var dimensions: [String: String] = [
      "touchGestureType": gestureType,
      "touchViewIdentifier": viewInfo.identifier,
      "touchViewClass": viewInfo.className
    ]
    if let direction {
      dimensions["touchScrollDirection"] = direction
    }

    ManualPerformanceEntries.shared.record(
      entry: MargeloAnalyticsPerformanceEntry(
        name: "app.touch.\(gestureType)",
        entryType: "user_interaction",
        startTimeMs: nowMs,
        durationMs: 0,
        dimensions: dimensions
      )
    )

    AnalyticsLogger.d(
      "Touch recorded: type=\(gestureType) view=\(viewInfo.identifier) " +
      "class=\(viewInfo.className)\(direction.map { " direction=\($0)" } ?? "")"
    )
  }
}

// MARK: - UIWindow swizzle extension

extension UIWindow {
  @objc func margelo_analytics_sendEvent(_ event: UIEvent) {
    // Call original implementation (swizzled)
    self.margelo_analytics_sendEvent(event)

    TouchTracker.shared.handleTouchEvent(event)
  }
}
#endif
