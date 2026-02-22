import Foundation
import QuartzCore
#if os(iOS)
import UIKit
#endif

public typealias OnTTIMeasuredCallback = (_ timestampMs: Double, _ ttiDurationMs: Double) -> Void

@objcMembers
public class TTIMeasurementView: UIView {
  private var measurementSent = false
  public var onMeasured: OnTTIMeasuredCallback?
  public var isAutoInjected: Bool = false
  public var ttiSource: String?

  public override func didMoveToWindow() {
    super.didMoveToWindow()
    guard !measurementSent, window != nil else { return }
    guard !AnalyticsSDK.ttiCaptured else { return }
    measurementSent = true
    AnalyticsSDK.markTTICaptured()

    let timestampMs = Date().timeIntervalSince1970 * 1000
    let ttiDurationMs = computeTTIDuration()
    let dimensions: [String: String] = ttiSource.map { ["ttiSource": $0] } ?? [:]

    ManualPerformanceEntries.shared.record(
      entry: MargeloAnalyticsPerformanceEntry(
        name: "margelo.tti",
        entryType: "measure",
        startTimeMs: timestampMs,
        durationMs: ttiDurationMs ?? 0,
        dimensions: dimensions
      )
    )

    AnalyticsLogger.i("TTI measured: timestampMs=\(timestampMs) ttiDurationMs=\(ttiDurationMs ?? -1)")

    onMeasured?(timestampMs, ttiDurationMs ?? -1)
  }

  private func computeTTIDuration() -> Double? {
    guard let appStartInfo = AnalyticsSDK.shared.getAppStartInfo() else { return nil }
    let currentUptimeMs = CACurrentMediaTime() * 1000.0
    let durationMs = currentUptimeMs - appStartInfo.startUptimeMs
    return durationMs >= 0 ? durationMs : nil
  }
}
