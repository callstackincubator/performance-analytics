internal import CallstackPerformanceAnalytics
internal import Foundation
internal import NitroModules

final class HybridPerformanceAnalytics: HybridPerformanceAnalyticsSpec {
  private let sdk = CallstackPerformanceAnalytics.shared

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
