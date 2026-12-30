internal import CallstackPerformanceAnalytics
internal import Foundation
internal import NitroModules

final class HybridPerformanceAnalytics: HybridPerformanceAnalyticsSpec {
  private let sdk = CallstackPerformanceAnalytics.shared

  override init() throws {
    try super.init()
    // The lab uses the CLI's launch arguments for transport and sampling, without ingest credentials.
    guard sdk.labEnabled,
          let host = UserDefaults.standard.string(forKey: "CALLSTACK_REGRESSION_LAB_HOST"),
          let url = URL(string: host) else { return }
    sdk.setup(host: url, apiKey: "", sampleIntervalMs: 0, enableBackgroundSampling: false)
  }

  func setup(host: String, apiKey: String, sampleIntervalMs: Double, enableBackgroundSampling: Bool,
             autoInjectFCP: Bool, enableTouchTracking: Bool) throws {
    guard let url = URL(string: host) else { throw URLError(.badURL) }
    sdk.setup(host: url, apiKey: apiKey, sampleIntervalMs: sampleIntervalMs,
              enableBackgroundSampling: enableBackgroundSampling, autoInjectFCP: autoInjectFCP,
              enableTouchTracking: enableTouchTracking)
  }

  func withdrawConsent() throws {
    sdk.withdrawConsent()
  }

  func flushNow() throws {
    sdk.flushNow()
  }
}
