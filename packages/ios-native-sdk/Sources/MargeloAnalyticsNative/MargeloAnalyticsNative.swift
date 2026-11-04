import Foundation

@objc(MargeloAnalyticsNative)
public final class MargeloAnalyticsNative: NSObject {
  @objc public static let shared = MargeloAnalyticsNative()

  private override init() {}

  @objc(preRegisterBackgroundTaskIfNeeded)
  public static func preRegisterBackgroundTaskIfNeeded() {
    StartupTiming.capture()
    BackgroundTransport.shared.preRegisterTaskIfNeeded()
  }

  @objc(setupWithHost:apiKey:sampleIntervalMs:enableBackgroundSampling:autoInjectTTI:enableTouchTracking:)
  public func setup(host: URL, apiKey: String, sampleIntervalMs: Double, enableBackgroundSampling: Bool, autoInjectTTI: Bool, enableTouchTracking: Bool) {
    AnalyticsSDK.shared.setup(
      host: host,
      apiKey: apiKey,
      sampleIntervalMs: sampleIntervalMs,
      enableBackgroundSampling: enableBackgroundSampling,
      autoInjectTTI: autoInjectTTI,
      enableTouchTracking: enableTouchTracking
    )
  }

  @objc(setupWithHost:apiKey:sampleIntervalMs:enableBackgroundSampling:autoInjectTTI:)
  public func setup(host: URL, apiKey: String, sampleIntervalMs: Double, enableBackgroundSampling: Bool, autoInjectTTI: Bool) {
    setup(host: host, apiKey: apiKey, sampleIntervalMs: sampleIntervalMs, enableBackgroundSampling: enableBackgroundSampling, autoInjectTTI: autoInjectTTI, enableTouchTracking: true)
  }

  @objc(setupWithHost:apiKey:sampleIntervalMs:enableBackgroundSampling:)
  public func setup(host: URL, apiKey: String, sampleIntervalMs: Double, enableBackgroundSampling: Bool) {
    setup(host: host, apiKey: apiKey, sampleIntervalMs: sampleIntervalMs, enableBackgroundSampling: enableBackgroundSampling, autoInjectTTI: true, enableTouchTracking: true)
  }

  @objc(flushNow)
  public func flushNow() {
    AnalyticsSDK.shared.flushNow()
  }

  @objc(attemptRecordStartupTimingIfNeeded)
  public func attemptRecordStartupTimingIfNeeded() {
    AnalyticsSDK.shared.attemptRecordStartupTimingIfNeeded()
  }

  @objc(readStoredPayloadFilesForDebugWithCompletion:)
  public func readStoredPayloadFilesForDebug(
    completion: @escaping ([String: [[String: String]]]) -> Void
  ) {
    AnalyticsSDK.shared.readStoredPayloadFilesForDebug(completion: completion)
  }

  @objc(mark:atMs:)
  public func mark(_ name: String, atMs: NSNumber? = nil) {
    if let atMs {
      ManualPerformanceEntries.shared.mark(name: name, atMs: atMs.doubleValue)
    } else {
      ManualPerformanceEntries.shared.mark(name: name)
    }
  }

  @objc(measure:startMark:endMark:)
  public func measure(_ name: String, startMark: String, endMark: String?) -> Bool {
    return ManualPerformanceEntries.shared.measure(name: name, startMark: startMark, endMark: endMark)
  }

  @objc(recordEntry:)
  public func recordEntry(_ entry: MargeloAnalyticsPerformanceEntry) {
    ManualPerformanceEntries.shared.record(entry: entry)
  }

  @objc(recordEntryWithName:entryType:startTimeMs:durationMs:metrics:dimensions:)
  public func recordEntry(
    name: String,
    entryType: String,
    startTimeMs: Double,
    durationMs: Double,
    metrics: [String: NSNumber],
    dimensions: [String: String]
  ) {
    ManualPerformanceEntries.shared.record(
      entry: MargeloAnalyticsPerformanceEntry(
        name: name,
        entryType: entryType,
        startTimeMs: startTimeMs,
        durationMs: durationMs,
        metrics: metrics,
        dimensions: dimensions
      )
    )
  }

  @objc(setRuntimeMetricsProvider:)
  public func setRuntimeMetricsProvider(_ provider: MargeloAnalyticsRuntimeMetricsProvider?) {
    AnalyticsSDK.shared.setRuntimeMetricsProvider(provider)
  }

  @objc(startAutomaticLifecycleTracking)
  public func startAutomaticLifecycleTracking() {
    AnalyticsSDK.shared.startAutomaticLifecycleTracking()
  }

  @objc(stopAutomaticLifecycleTracking)
  public func stopAutomaticLifecycleTracking() {
    AnalyticsSDK.shared.stopAutomaticLifecycleTracking()
  }

  @objc(handleEarlyInitialization)
  public func handleEarlyInitialization() {
    AnalyticsSDK.shared.handleEarlyInitialization()
  }

  @objc(handleDidBecomeActive)
  public func handleDidBecomeActive() {
    AnalyticsSDK.shared.handleDidBecomeActive()
  }

  @objc(handleDidEnterBackground)
  public func handleDidEnterBackground() {
    AnalyticsSDK.shared.handleDidEnterBackground()
  }
}
