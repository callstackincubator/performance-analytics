import Foundation
import MetricKit

/// MetricKit's reporting period can span several process sessions.
final class MetricKitHitchCollector: NSObject, MXMetricManagerSubscriber {
  private let receive: (Int64, [String: Double], [String: String]) -> Void

  init(receive: @escaping (Int64, [String: Double], [String: String]) -> Void) {
    self.receive = receive
    super.init()
  }

  private var subscribed = false

  func start() {
    guard !subscribed else { return }
    subscribed = true
    MXMetricManager.shared.add(self)
  }

  func stop() {
    guard subscribed else { return }
    subscribed = false
    MXMetricManager.shared.remove(self)
  }

  func didReceive(_ payloads: [MXMetricPayload]) {
    guard #available(iOS 14.0, *) else { return }
    for payload in payloads {
      guard let animation = payload.animationMetrics else { continue }
      let begin = payload.timeStampBegin.timeIntervalSince1970 * 1000
      let end = payload.timeStampEnd.timeIntervalSince1970 * 1000
      let scroll = animation.scrollHitchTimeRatio
      var metrics = ["periodStartMs": begin, "periodEndMs": end, "scrollHitchTimeRatio": scroll.value]
      var dimensions = ["scrollHitchTimeRatioUnit": scroll.unit.symbol]
      #if compiler(>=6.2)
      if #available(iOS 26.0, *) {
        let hitch = animation.hitchTimeRatio
        metrics["animationHitchTimeRatio"] = hitch.value
        dimensions["animationHitchTimeRatioUnit"] = hitch.unit.symbol
      }
      #endif
      receive(Int64(end), metrics, dimensions)
    }
  }
}
