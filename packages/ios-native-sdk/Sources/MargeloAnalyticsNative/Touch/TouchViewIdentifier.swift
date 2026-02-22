#if os(iOS)
import UIKit

internal struct TouchedViewInfo {
  let identifier: String
  let className: String
}

internal enum TouchViewIdentifier {
  /// Identify a view by extracting the best available identifier.
  /// Priority: accessibilityIdentifier > class name
  static func identify(_ view: UIView) -> TouchedViewInfo {
    let className = String(describing: type(of: view))

    if let accessibilityId = view.accessibilityIdentifier, !accessibilityId.isEmpty {
      return TouchedViewInfo(identifier: accessibilityId, className: className)
    }

    return TouchedViewInfo(identifier: className, className: className)
  }

  /// Walk up the view hierarchy from the given view to find the nearest
  /// UIScrollView ancestor. Used for scroll/swipe gestures so the event
  /// is attributed to the scroll container, not a child view.
  /// Returns nil if no scrollable ancestor is found.
  static func findScrollableParent(_ view: UIView) -> UIView? {
    var current: UIView? = view
    while let candidate = current {
      if candidate is UIScrollView {
        return candidate
      }
      current = candidate.superview
    }
    return nil
  }
}
#endif
