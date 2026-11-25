import UIKit

private final class FirstDrawLayer: CALayer {
  var onDisplay: (() -> Void)?

  override func display() {
    onDisplay?()
  }
}

@objcMembers
public final class MeasurementView: UIView {
  public var onFirstDrawnFinished: ((Double) -> Void)?
  private var drawLayer: FirstDrawLayer?
  private var didMeasure = false

  public override func didMoveToWindow() {
    super.didMoveToWindow()
    drawLayer?.removeFromSuperlayer()
    drawLayer = nil
    guard window != nil, !didMeasure else { return }

    // A nonempty layer participates in the display pass even for a zero-size marker.
    let marker = FirstDrawLayer()
    marker.bounds = CGRect(x: 0, y: 0, width: 1, height: 1)
    marker.onDisplay = { [weak self, weak marker] in
      DispatchQueue.main.async {
        guard let self, let marker, self.drawLayer === marker else { return }
        let timestampMs = Date().timeIntervalSince1970 * 1000
        self.didMeasure = true
        self.drawLayer = nil
        marker.removeFromSuperlayer()
        self.onFirstDrawnFinished?(timestampMs)
      }
    }
    drawLayer = marker
    layer.addSublayer(marker)
    marker.setNeedsDisplay()
  }
}
