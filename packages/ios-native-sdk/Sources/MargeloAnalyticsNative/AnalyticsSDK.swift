import Foundation
#if os(iOS)
import UIKit
#endif

final class AnalyticsSDK: NSObject {
  static let shared = AnalyticsSDK()

  private let batterySampleIntervalMs: Int64 = 60_000
  private let metricsSignatureLocale = Locale(identifier: "en_US_POSIX")
  private let queue = DispatchQueue(label: "com.margeloanalyticssdk.analytics")
  private var apiToken: String?
  private var sampleIntervalMs: Double = 10_000
  private var enableBackgroundSampling: Bool = false
  private var isForeground: Bool = false
  private var appStartEpochMs: Int64 = 0
  private var sessionId: String?
  private var deviceInfo: [String: Any]?
  private var sessionMetadata: [String: Any]?
  private var timer: DispatchSourceTimer?
  private let dataStore = DataStore()
  private var didRegisterBackgroundTask = false
  private var didRecordStartupTiming = false
  private var didRequestBatteryMonitoring = false
  private var lastThermalMetricsSignature: String?
  private var lastBatteryMetricsSignature: String?
  private var lastBatterySampleEpochMs: Int64 = 0
  private var runtimeMetricsProvider: MargeloAnalyticsRuntimeMetricsProvider?
  private var lifecycleObservers: [NSObjectProtocol] = []

  private override init() {}

  func setRuntimeMetricsProvider(_ provider: MargeloAnalyticsRuntimeMetricsProvider?) {
    queue.async {
      self.runtimeMetricsProvider = provider
    }
  }

  func startAutomaticLifecycleTracking() {
    queue.async {
      guard self.lifecycleObservers.isEmpty else {
        return
      }

      self.handleEarlyInitializationLocked()

      #if os(iOS)
      let center = NotificationCenter.default
      let activeObserver = center.addObserver(
        forName: UIApplication.didBecomeActiveNotification,
        object: nil,
        queue: nil
      ) { [weak self] _ in
        self?.handleDidBecomeActive()
      }
      let backgroundObserver = center.addObserver(
        forName: UIApplication.didEnterBackgroundNotification,
        object: nil,
        queue: nil
      ) { [weak self] _ in
        self?.handleDidEnterBackground()
      }

      self.lifecycleObservers = [activeObserver, backgroundObserver]
      #endif
    }
  }

  func stopAutomaticLifecycleTracking() {
    queue.async {
      let center = NotificationCenter.default
      self.lifecycleObservers.forEach { center.removeObserver($0) }
      self.lifecycleObservers.removeAll()
    }
  }

  @objc(handleEarlyInitialization)
  func handleEarlyInitialization() {
    queue.async {
      self.handleEarlyInitializationLocked()
    }
  }

  @objc(handleDidBecomeActive)
  func handleDidBecomeActive() {
    queue.async {
      self.isForeground = true
      guard self.apiToken != nil else {
        return
      }
      self.ensureSession()
      self.startSampling()
    }
  }

  @objc(handleDidEnterBackground)
  func handleDidEnterBackground() {
    queue.async {
      self.isForeground = false
      if !self.enableBackgroundSampling {
        self.stopSampling()
      }
      self.flushToDisk()
      BackgroundTransport.shared.scheduleBackgroundUpload()
    }
  }

  func setup(apiToken: String, sampleIntervalMs: Double, enableBackgroundSampling: Bool) {
    queue.async {
      self.handleEarlyInitializationLocked()
      self.apiToken = apiToken
      self.sampleIntervalMs = max(1_000, sampleIntervalMs)
      self.enableBackgroundSampling = enableBackgroundSampling
      self.ensureSession()
      self.dataStore.promoteStaleCurrentSessions(activeSessionId: self.sessionId)
      self.startSampling()
    }
  }

  func flushNow() {
    queue.async {
      guard self.apiToken != nil else {
        return
      }
      self.ensureSession()
      self.collectAndBufferSample {
        self.flushToDisk()
        _ = BackgroundTransport.shared.flushPending(dataStore: self.dataStore, apiToken: self.apiToken)
      }
    }
  }

  func readStoredPayloadFilesForDebug(completion: @escaping ([String: [[String: String]]]) -> Void) {
    queue.async {
      completion(self.dataStore.readStoredPayloadFilesForDebug())
    }
  }

  private func handleEarlyInitializationLocked() {
    if self.appStartEpochMs == 0 {
      self.appStartEpochMs = Int64(Date().timeIntervalSince1970 * 1000)
    }
    self.enableBatteryMonitoringIfNeeded()
    if self.sessionId == nil {
      self.sessionId = UUID().uuidString
      self.didRecordStartupTiming = false
      self.resetEnvironmentalMetricsState()
    }
    self.dataStore.promoteStaleCurrentSessions(activeSessionId: self.sessionId)
    self.registerBackgroundTasksIfNeeded()
  }

  private func enableBatteryMonitoringIfNeeded() {
    #if os(iOS)
    guard !didRequestBatteryMonitoring else {
      return
    }
    didRequestBatteryMonitoring = true
    DispatchQueue.main.async {
      if !UIDevice.current.isBatteryMonitoringEnabled {
        UIDevice.current.isBatteryMonitoringEnabled = true
      }
    }
    #endif
  }

  private func registerBackgroundTasksIfNeeded() {
    guard !didRegisterBackgroundTask else {
      return
    }
    didRegisterBackgroundTask = true
    BackgroundTransport.shared.registerTaskIfNeeded(dataStore: dataStore) { [weak self] in
      self?.apiToken
    }
  }

  private func ensureSession() {
    if sessionId == nil {
      sessionId = UUID().uuidString
      sessionMetadata = nil
      didRecordStartupTiming = false
      resetEnvironmentalMetricsState()
    }
    if deviceInfo == nil {
      var info = DeviceInfo.collect()
      info["appStartEpochMs"] = appStartEpochMs
      deviceInfo = info
    }
    if sessionMetadata == nil {
      let metadata = runtimeMetricsProvider?.getMetadata() ?? [:]
      sessionMetadata = metadata.isEmpty ? nil : metadata
    }
    recordStartupTimingIfNeeded()
  }

  private func startSampling() {
    guard timer == nil else {
      return
    }

    let sampleIntervalNs = UInt64(sampleIntervalMs * 1_000_000)
    let timer = DispatchSource.makeTimerSource(queue: queue)
    timer.schedule(deadline: .now(), repeating: .nanoseconds(Int(sampleIntervalNs)))
    timer.setEventHandler { [weak self] in
      self?.collectAndBufferSample()
    }
    self.timer = timer
    timer.resume()
  }

  private func stopSampling() {
    timer?.cancel()
    timer = nil
  }

  private func collectAndBufferSample(onComplete: (() -> Void)? = nil) {
    getJSHeapInfoAsync { [weak self] jsHeapInfo in
      guard let self else {
        onComplete?()
        return
      }

      let timestamp = Int64(Date().timeIntervalSince1970 * 1000)
      var memoryMetrics = MetricsCollector.collectMemory()
      for (key, value) in jsHeapInfo {
        memoryMetrics[key] = value
      }
      dataStore.addSample(type: "memory", timestamp: timestamp, metrics: memoryMetrics)
      dataStore.addSample(type: "cpu", timestamp: timestamp, metrics: MetricsCollector.collectCPU())
      bufferEnvironmentalSamples(timestamp: timestamp)
      bufferRuntimePerformanceEntrySamples(timestamp: timestamp)
      bufferManualPerformanceEntrySamples(timestamp: timestamp)

      if !isForeground && !enableBackgroundSampling {
        flushToDisk()
      }

      onComplete?()
    }
  }

  private func bufferEnvironmentalSamples(timestamp: Int64) {
    let thermalMetrics = MetricsCollector.collectThermal()
    let thermalSignature = metricsSignature(thermalMetrics)
    if thermalSignature != lastThermalMetricsSignature {
      lastThermalMetricsSignature = thermalSignature
      dataStore.addSample(type: "thermal", timestamp: timestamp, metrics: thermalMetrics)
    }

    if shouldSampleBattery(timestamp: timestamp) {
      let batteryMetrics = MetricsCollector.collectBattery()
      let batterySignature = metricsSignature(batteryMetrics)
      lastBatterySampleEpochMs = timestamp
      if batterySignature != lastBatteryMetricsSignature {
        lastBatteryMetricsSignature = batterySignature
        dataStore.addSample(type: "battery", timestamp: timestamp, metrics: batteryMetrics)
      }
    }
  }

  private func shouldSampleBattery(timestamp: Int64) -> Bool {
    return lastBatterySampleEpochMs == 0 || (timestamp - lastBatterySampleEpochMs) >= batterySampleIntervalMs
  }

  private func metricsSignature(_ metrics: [String: Double]) -> String {
    return metrics
      .sorted { $0.key < $1.key }
      .map { key, value in
        "\(key)=\(String(format: "%.6f", locale: metricsSignatureLocale, value))"
      }
      .joined(separator: "|")
  }

  private func resetEnvironmentalMetricsState() {
    lastThermalMetricsSignature = nil
    lastBatteryMetricsSignature = nil
    lastBatterySampleEpochMs = 0
  }

  private func getJSHeapInfoAsync(completion: @escaping ([String: Double]) -> Void) {
    guard let provider = runtimeMetricsProvider else {
      completion([:])
      return
    }

    provider.getJSHeapInfoAsync { [weak self] heapInfo in
      var metrics: [String: Double] = [:]
      metrics.reserveCapacity(heapInfo.count)
      for (key, value) in heapInfo {
        metrics[key] = value.doubleValue
      }

      guard let self else {
        completion(metrics)
        return
      }
      self.queue.async {
        completion(metrics)
      }
    }
  }

  private func flushToDisk() {
    let timestamp = Int64(Date().timeIntervalSince1970 * 1000)
    bufferRuntimePerformanceEntrySamples(timestamp: timestamp)
    bufferManualPerformanceEntrySamples(timestamp: timestamp)

    guard let sessionId, let deviceInfo else {
      return
    }
    dataStore.flushCurrentSessionToDisk(
      sessionId: sessionId,
      device: deviceInfo,
      sessionMetadata: sessionMetadata ?? [:]
    )
  }

  private func recordStartupTimingIfNeeded() {
    guard !didRecordStartupTiming else {
      return
    }
    didRecordStartupTiming = true

    let rawStartupTiming = runtimeMetricsProvider?.getStartupTiming() ?? [:]
    guard !rawStartupTiming.isEmpty else {
      return
    }

    var startupTimingMetrics: [String: Double] = [:]
    startupTimingMetrics.reserveCapacity(rawStartupTiming.count)
    for (key, value) in rawStartupTiming {
      startupTimingMetrics[key] = value.doubleValue
    }

    dataStore.addSample(
      type: "startup",
      timestamp: Int64(Date().timeIntervalSince1970 * 1000),
      metrics: startupTimingMetrics
    )
  }

  private func bufferRuntimePerformanceEntrySamples(timestamp: Int64) {
    let rawEntries = runtimeMetricsProvider?.drainPerformanceEntries() ?? []
    guard !rawEntries.isEmpty else {
      return
    }

    for rawEntry in rawEntries {
      guard let entryName = rawEntry["name"] as? String,
            let entryType = rawEntry["entryType"] as? String,
            let startTimeMs = doubleValue(from: rawEntry["startTimeMs"])
      else {
        continue
      }
      if isDevToolsDetail(rawEntry["detail"]) {
        continue
      }

      var metrics: [String: Double] = [
        "performanceStartTimeMs": startTimeMs,
        "performanceDurationMs": doubleValue(from: rawEntry["durationMs"]) ?? 0,
      ]

      addMetricIfPresent(from: rawEntry, sourceKey: "processingStartMs", metricKey: "performanceProcessingStartTimeMs", metrics: &metrics)
      addMetricIfPresent(from: rawEntry, sourceKey: "processingEndMs", metricKey: "performanceProcessingEndTimeMs", metrics: &metrics)
      addMetricIfPresent(from: rawEntry, sourceKey: "taskEndTimeMs", metricKey: "performanceTaskEndTimeMs", metrics: &metrics)
      addMetricIfPresent(from: rawEntry, sourceKey: "interactionId", metricKey: "performanceInteractionId", metrics: &metrics)

      addMetricIfPresent(from: rawEntry, sourceKey: "fetchStartMs", metricKey: "performanceFetchStartTimeMs", metrics: &metrics)
      addMetricIfPresent(from: rawEntry, sourceKey: "requestStartMs", metricKey: "performanceRequestStartTimeMs", metrics: &metrics)
      addMetricIfPresent(from: rawEntry, sourceKey: "connectStartMs", metricKey: "performanceConnectStartTimeMs", metrics: &metrics)
      addMetricIfPresent(from: rawEntry, sourceKey: "connectEndMs", metricKey: "performanceConnectEndTimeMs", metrics: &metrics)
      addMetricIfPresent(from: rawEntry, sourceKey: "responseStartMs", metricKey: "performanceResponseStartTimeMs", metrics: &metrics)
      addMetricIfPresent(from: rawEntry, sourceKey: "responseEndMs", metricKey: "performanceResponseEndTimeMs", metrics: &metrics)
      addMetricIfPresent(from: rawEntry, sourceKey: "responseStatusCode", metricKey: "performanceResponseStatusCode", metrics: &metrics)
      addMetricIfPresent(from: rawEntry, sourceKey: "encodedBodySizeBytes", metricKey: "performanceEncodedBodySizeBytes", metrics: &metrics)
      addMetricIfPresent(from: rawEntry, sourceKey: "decodedBodySizeBytes", metricKey: "performanceDecodedBodySizeBytes", metrics: &metrics)

      let dimensions: [String: String] = [
        "entryType": entryType,
        "entryName": entryName,
      ]
      var attributes: [String: Any] = [:]
      if let detail = rawEntry["detail"], !(detail is NSNull) {
        attributes["entryDetail"] = detail
      }

      dataStore.addSample(
        type: "performance",
        timestamp: timestamp,
        metrics: metrics,
        dimensions: dimensions,
        attributes: attributes
      )
    }
  }

  private func bufferManualPerformanceEntrySamples(timestamp: Int64) {
    let entries = ManualPerformanceEntries.shared.drainEntries()
    guard !entries.isEmpty else {
      return
    }

    for entry in entries {
      var metrics: [String: Double] = [
        "performanceStartTimeMs": entry.startTimeMs,
        "performanceDurationMs": entry.durationMs,
      ]

      for (key, value) in entry.metrics {
        metrics[key] = value.doubleValue
      }

      var dimensions = entry.dimensions
      dimensions["entryType"] = dimensions["entryType"] ?? entry.entryType
      dimensions["entryName"] = dimensions["entryName"] ?? entry.name

      dataStore.addSample(
        type: "performance",
        timestamp: timestamp,
        metrics: metrics,
        dimensions: dimensions
      )
    }
  }

  private func addMetricIfPresent(
    from rawEntry: [String: Any],
    sourceKey: String,
    metricKey: String,
    metrics: inout [String: Double]
  ) {
    guard let value = doubleValue(from: rawEntry[sourceKey]) else {
      return
    }
    metrics[metricKey] = value
  }

  private func isDevToolsDetail(_ rawDetail: Any?) -> Bool {
    if let detail = rawDetail as? [String: Any] {
      return detail["devtools"] != nil
    }
    if let detail = rawDetail as? [AnyHashable: Any] {
      return detail.keys.contains { key in
        String(describing: key) == "devtools"
      }
    }
    return false
  }

  private func doubleValue(from rawValue: Any?) -> Double? {
    if let value = rawValue as? Double {
      return value
    }
    if let value = rawValue as? NSNumber {
      return value.doubleValue
    }
    return nil
  }
}
