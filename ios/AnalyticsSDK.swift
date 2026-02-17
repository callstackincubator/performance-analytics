import Foundation

@_silgen_name("MargeloAnalyticsGetJSHeapInfoAsync")
private func nativeMargeloAnalyticsGetJSHeapInfoAsync(
  _ callback: @escaping @convention(block) (NSDictionary) -> Void
)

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

  private override init() {}

  @objc(handleEarlyInitialization)
  public func handleEarlyInitialization() {
    queue.async {
      if self.appStartEpochMs == 0 {
        self.appStartEpochMs = Int64(Date().timeIntervalSince1970 * 1000)
      }
      if self.sessionId == nil {
        self.sessionId = UUID().uuidString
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
    }
    if deviceInfo == nil {
      var metadata = DeviceInfo.collect()
      metadata["appStartEpochMs"] = appStartEpochMs
      deviceInfo = metadata
    }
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

      if !isForeground && !enableBackgroundSampling {
        flushToDisk()
      }

      onComplete?()
    }
  }

  private func getJSHeapInfoAsync(completion: @escaping ([String: Double]) -> Void) {
    nativeMargeloAnalyticsGetJSHeapInfoAsync { [weak self] heapInfo in
      let heapInfoMap = heapInfo as? [String: NSNumber] ?? [:]
      var metrics: [String: Double] = [:]
      metrics.reserveCapacity(heapInfoMap.count)
      for (key, value) in heapInfoMap {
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
    guard let sessionId, let deviceInfo else {
      return
    }
    dataStore.flushCurrentSessionToDisk(sessionId: sessionId, device: deviceInfo)
  }
}
