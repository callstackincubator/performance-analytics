import Foundation

@objc public final class AnalyticsSDK: NSObject {
  @objc public static let shared = AnalyticsSDK()

  private let queue = DispatchQueue(label: "com.margeloanalyticssdk.analytics")
  private var apiToken: String?
  private var sampleIntervalMs: Double = 10_000
  private var enableBackgroundSampling: Bool = false
  private var isForeground: Bool = false
  private var appStartEpochMs: Int64 = 0
  private var sessionId: String?
  private var deviceInfo: [String: Any]?
  private var timer: DispatchSourceTimer?
  private let dataStore = DataStore()
  private var didRegisterBackgroundTask = false
  private var didRecordStartupTiming = false

  private override init() {}

  @objc(handleEarlyInitialization)
  public func handleEarlyInitialization() {
    queue.async {
      if self.appStartEpochMs == 0 {
        self.appStartEpochMs = Int64(Date().timeIntervalSince1970 * 1000)
      }
      if self.sessionId == nil {
        self.sessionId = UUID().uuidString
        self.didRecordStartupTiming = false
      }
      self.dataStore.promoteStaleCurrentSessions(activeSessionId: self.sessionId)
      self.registerBackgroundTasksIfNeeded()
    }
  }

  @objc(handleDidBecomeActive)
  public func handleDidBecomeActive() {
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
  public func handleDidEnterBackground() {
    queue.async {
      self.isForeground = false
      if !self.enableBackgroundSampling {
        self.stopSampling()
      }
      self.flushToDisk()
      BackgroundTransport.shared.scheduleBackgroundUpload()
    }
  }

  @objc(setupWithApiToken:sampleIntervalMs:enableBackgroundSampling:)
  public func setup(apiToken: String, sampleIntervalMs: Double, enableBackgroundSampling: Bool) {
    queue.async {
      self.apiToken = apiToken
      self.sampleIntervalMs = max(1_000, sampleIntervalMs)
      self.enableBackgroundSampling = enableBackgroundSampling
      self.ensureSession()
      self.dataStore.promoteStaleCurrentSessions(activeSessionId: self.sessionId)
      self.startSampling()
    }
  }

  @objc(flushNow)
  public func flushNow() {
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
      didRecordStartupTiming = false
    }
    if deviceInfo == nil {
      var metadata = DeviceInfo.collect()
      metadata["appStartEpochMs"] = appStartEpochMs
      deviceInfo = metadata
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
      bufferPerformanceEntrySamples(timestamp: timestamp)

      if !isForeground && !enableBackgroundSampling {
        flushToDisk()
      }

      onComplete?()
    }
  }

  private func getJSHeapInfoAsync(completion: @escaping ([String: Double]) -> Void) {
    JSRuntimeMetricsBridge.getJSHeapInfoAsync { [weak self] heapInfo in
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
    bufferPerformanceEntrySamples(timestamp: timestamp)

    guard let sessionId, let deviceInfo else {
      return
    }
    dataStore.flushCurrentSessionToDisk(sessionId: sessionId, device: deviceInfo)
  }

  private func recordStartupTimingIfNeeded() {
    guard !didRecordStartupTiming else {
      return
    }
    didRecordStartupTiming = true

    let rawStartupTiming = JSRuntimeMetricsBridge.getStartupTiming() as? [String: NSNumber] ?? [:]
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

  private func bufferPerformanceEntrySamples(timestamp: Int64) {
    let rawEntries = JSRuntimeMetricsBridge.drainPerformanceEntries() as? [[String: Any]] ?? []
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

      var metrics: [String: Double] = [
        "performanceStartTimeMs": startTimeMs,
        "performanceDurationMs": doubleValue(from: rawEntry["durationMs"]) ?? 0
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

      dataStore.addSample(
        type: "performance",
        timestamp: timestamp,
        metrics: metrics,
        dimensions: [
          "entryType": entryType,
          "entryName": entryName,
        ]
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
