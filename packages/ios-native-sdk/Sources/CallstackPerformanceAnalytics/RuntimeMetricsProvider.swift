import Foundation

@objc public protocol MargeloAnalyticsRuntimeMetricsProvider {
  func getJSHeapInfoAsync(_ callback: @escaping ([String: NSNumber]) -> Void)
  func drainPerformanceEntries() -> [[String: Any]]
  func getStartupTiming() -> [String: NSNumber]
  func getMetadata() -> [String: Any]
}
