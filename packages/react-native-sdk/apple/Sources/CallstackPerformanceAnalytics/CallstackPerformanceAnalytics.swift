import UIKit

@objc(CallstackPerformanceAnalytics)
public final class CallstackPerformanceAnalytics: NSObject {
  @objc public static let shared = CallstackPerformanceAnalytics()

  private override init() {}

  @objc(preRegisterBackgroundTaskIfNeeded)
  public static func preRegisterBackgroundTaskIfNeeded() {
    StartupTiming.capture()
    if !LabMode.enabled { BackgroundTransport.shared.preRegisterTaskIfNeeded() }
  }

  @objc(setupWithHost:apiKey:sampleIntervalMs:enableBackgroundSampling:autoInjectFCP:enableTouchTracking:)
  public func setup(host: URL, apiKey: String, sampleIntervalMs: Double, enableBackgroundSampling: Bool, autoInjectFCP: Bool, enableTouchTracking: Bool) {
    guard LabMode.enabled || BackgroundTransport.allowsHost(host) else {
      AnalyticsLogger.e("Invalid SDK host. Production builds require HTTPS.")
      return
    }
    AnalyticsSDK.shared.setup(
      host: host,
      apiKey: apiKey,
      sampleIntervalMs: sampleIntervalMs,
      enableBackgroundSampling: enableBackgroundSampling,
      autoInjectFCP: autoInjectFCP,
      enableTouchTracking: enableTouchTracking
    )
  }

  @objc(setupWithHost:apiKey:sampleIntervalMs:enableBackgroundSampling:autoInjectFCP:)
  public func setup(host: URL, apiKey: String, sampleIntervalMs: Double, enableBackgroundSampling: Bool, autoInjectFCP: Bool) {
    setup(host: host, apiKey: apiKey, sampleIntervalMs: sampleIntervalMs, enableBackgroundSampling: enableBackgroundSampling, autoInjectFCP: autoInjectFCP, enableTouchTracking: false)
  }

  @objc(setupWithHost:apiKey:sampleIntervalMs:enableBackgroundSampling:)
  public func setup(host: URL, apiKey: String, sampleIntervalMs: Double, enableBackgroundSampling: Bool) {
    setup(host: host, apiKey: apiKey, sampleIntervalMs: sampleIntervalMs, enableBackgroundSampling: enableBackgroundSampling, autoInjectFCP: true, enableTouchTracking: false)
  }

  @objc(configureLabWithSampleIntervalMs:)
  public func configureLab(sampleIntervalMs: NSNumber?) {
    AnalyticsSDK.shared.configureLab(sampleIntervalMs: sampleIntervalMs?.doubleValue)
  }

  @objc(labEventWithName:kind:startMs:durationMs:)
  public func labEvent(name: String, kind: String, startMs: Double, durationMs: Double) {
    AnalyticsSDK.shared.labEvent(name: name, kind: kind, startMs: startMs, durationMs: durationMs)
  }

  @objc public var labEnabled: Bool { AnalyticsSDK.shared.labEnabled }

  @objc(observeFirstContentfulPaintInView:source:)
  public func observeFirstContentfulPaint(in view: UIView, source: String) {
    AnalyticsSDK.shared.observeFirstContentfulPaint(in: view, source: source)
  }

  @objc public var startupMarks: [String: Any] {
    var marks: [String: Any] = [:]
    marks["processStart"] = StartupTiming.processStartUptimeMs
    if let launch = StartupTiming.launch {
      marks["launchStart"] = launch.startUptimeMs
      marks["startType"] = launch.startType.rawValue
    }
    return marks
  }

  @objc(markFrameScope:phase:from:transition:)
  public func markFrameScope(_ screen: String, phase: String, from: String, transition: String) {
    if #available(iOS 18.0, *) {
      FrameCollector.shared.mark(screen: screen, phase: phase, from: from, transition: transition)
    }
  }

  @objc(finishFrameTransition:outcome:)
  public func finishFrameTransition(_ transition: String, outcome: String) {
    if #available(iOS 18.0, *) { FrameCollector.shared.finish(transition: transition, outcome: outcome) }
  }

  @objc public func withdrawConsent() {
    AnalyticsSDK.shared.withdrawConsent()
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
    guard !LabMode.enabled else { return }
    if let atMs {
      ManualPerformanceEntries.shared.mark(name: name, atMs: atMs.doubleValue)
    } else {
      ManualPerformanceEntries.shared.mark(name: name)
    }
  }

  @objc(measure:startMark:endMark:)
  public func measure(_ name: String, startMark: String, endMark: String?) -> Bool {
    guard !LabMode.enabled else { return false }
    return ManualPerformanceEntries.shared.measure(name: name, startMark: startMark, endMark: endMark)
  }

  /// Returns false without queuing an event if any field is invalid.
  @discardableResult
  public func record(
    _ name: String,
    metrics: [String: MetricValue],
    dimensions: [String: String] = [:],
    outcome: MetricOutcome? = nil
  ) -> Bool {
    guard !name.allSatisfy(\.isWhitespace), !metrics.isEmpty else { return false }
    for key in dimensions.keys {
      guard !key.allSatisfy(\.isWhitespace), key != "entryName", key != "entryType",
            key != "outcome", !key.hasPrefix("unit.") else { return false }
    }

    var values: [String: NSNumber] = [:]
    var labels = dimensions
    for (key, metric) in metrics {
      guard !key.allSatisfy(\.isWhitespace), key != "performanceStartTimeMs",
            key != "performanceDurationMs", metric.value.isFinite,
            !metric.unit.allSatisfy(\.isWhitespace) else { return false }
      values[key] = NSNumber(value: metric.value)
      labels["unit.\(key)"] = metric.unit
    }
    labels["outcome"] = outcome?.rawValue

    let timestampMs = Date().timeIntervalSince1970 * 1000
    let entry = MargeloAnalyticsPerformanceEntry(
      name: name, entryType: "metric", startTimeMs: timestampMs,
      durationMs: 0, metrics: values, dimensions: labels
    )
    return enqueue(entry)
  }

  @objc(recordEntry:)
  public func recordEntry(_ entry: MargeloAnalyticsPerformanceEntry) {
    _ = enqueue(entry)
  }

  private func enqueue(_ entry: MargeloAnalyticsPerformanceEntry) -> Bool {
    if LabMode.enabled {
      guard entry.entryType == "metric" else { return false }
      AnalyticsSDK.shared.recordLabMetric(entry)
      return true
    }
    return ManualPerformanceEntries.shared.record(entry: entry)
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
    recordEntry(
      MargeloAnalyticsPerformanceEntry(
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
