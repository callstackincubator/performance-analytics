import Foundation
import QuartzCore
#if os(iOS)
import UIKit
#endif

enum AppStartType: String {
  case cold
  case warm

  var metricValue: Double {
    switch self {
    case .cold: return 1.0
    case .warm: return 2.0
    }
  }
}

struct AppStartInfo {
  let startUptimeMs: Double
  let startType: AppStartType
}

final class AnalyticsSDK: NSObject {
  static let shared = AnalyticsSDK()

  private let batterySampleIntervalMs: Int64 = 60_000
  private let startupTimingStartKey = "reactNativeStartupStartTimeMs"
  private let startupTimingEndKey = "reactNativeStartupEndTimeMs"
  private let startupTimingDurationKey = "reactNativeStartupTotalDurationMs"
  private let appStartTimeKey = "appStartTimeMs"
  private let appStartTimeStartKey = "appStartTimeStartUptimeMs"
  private let appStartTimeEndKey = "appStartTimeEndUptimeMs"
  private let appStartTimeTypeKey = "appStartTimeType"
  private let metricsSignatureLocale = Locale(identifier: "en_US_POSIX")
  private let queue = DispatchQueue(label: "com.margeloanalyticssdk.analytics")
  private var host: URL?
  private var apiKey: String?
  private var sampleIntervalMs: Double = 10_000
  private var enableBackgroundSampling: Bool = false
  private var autoInjectFCP: Bool = false
  private var labOverrides: LabOverrides?
  let labEnabled = LabMode.enabled
  private var appStartEpochMs: Int64 = 0
  private var sessionId: String?
  private var deviceInfo: [String: Any]?
  private var sessionMetadata: [String: Any]?
  private var timer: DispatchSourceTimer?
  private var uploadTimer: DispatchSourceTimer?
  private lazy var dataStore = DataStore()
  // MetricKit removes subscribers asynchronously. Keep the subscriber alive across opt-outs.
  private lazy var metricKitHitches = MetricKitHitchCollector { [weak self] timestamp, metrics, dimensions in
    guard let self else { return }
    self.queue.async {
      guard self.apiKey != nil, let begin = metrics["periodStartMs"],
            begin >= self.metricKitPeriodStart else { return }
      self.dataStore.addSample(type: "metricKitHitches", timestamp: timestamp,
                               metrics: metrics, dimensions: dimensions)
      self.flushToDisk()
    }
  }
  private var metricKitPeriodStart: Double = .infinity
  private var didRecordStartupTiming = false
  private var didRequestBatteryMonitoring = false
  private var fcpCaptured = false
  private weak var pendingFCPView: MeasurementView?
  private var lastThermalMetricsSignature: String?
  private var lastBatteryMetricsSignature: String?
  private var lastBatterySampleEpochMs: Int64 = 0
  private var runtimeMetricsProvider: MargeloAnalyticsRuntimeMetricsProvider?
  private var lifecycleObservers: [NSObjectProtocol] = []
  private var observeFCPAfterActivation: (() -> Void)?

  private override init() {}

  func setRuntimeMetricsProvider(_ provider: MargeloAnalyticsRuntimeMetricsProvider?) {
    queue.async {
      self.runtimeMetricsProvider = provider
      AnalyticsLogger.i("Runtime metrics provider updated. available=\(provider != nil)")
    }
  }

  func startAutomaticLifecycleTracking() {
    queue.async {
      guard self.lifecycleObservers.isEmpty else {
        AnalyticsLogger.d("Lifecycle tracking already active.")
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
      AnalyticsLogger.i("Automatic lifecycle tracking enabled.")
      #endif
    }
  }

  func stopAutomaticLifecycleTracking() {
    queue.async {
      let center = NotificationCenter.default
      self.lifecycleObservers.forEach { center.removeObserver($0) }
      self.lifecycleObservers.removeAll()
      AnalyticsLogger.i("Automatic lifecycle tracking disabled.")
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
    StartupTiming.recordActivation()
    DispatchQueue.main.async {
      self.observeFCPAfterActivation?()
      self.observeFCPAfterActivation = nil
    }
    queue.async {
      AnalyticsLogger.d("App entered foreground.")
      if self.labEnabled {
        if self.autoInjectFCP { self.observeNativeFCPIfNeeded() }
        return
      }
      guard self.apiKey != nil else {
        AnalyticsLogger.d("Foreground ignored: setup() not called yet.")
        return
      }
      self.ensureSession()
      self.startSampling()
      if self.autoInjectFCP {
        self.observeNativeFCPIfNeeded()
      }
    }
  }

  @objc(handleDidEnterBackground)
  func handleDidEnterBackground() {
    queue.async {
      guard !self.labEnabled, self.apiKey != nil else { return }
      AnalyticsLogger.d("App entered background.")
      if !self.enableBackgroundSampling {
        self.stopSampling()
      }
      self.sealAndUpload()
      BackgroundTransport.shared.scheduleBackgroundUpload()
    }
  }

  /// Lab-mode options from JS (`AnalyticsConfig.lab`). Must be called before `setup`. Ignored (with a warning)
  /// unless the build has the CALLSTACK_REGRESSION_LAB flag and a lab host is supplied.
  func configureLab(sampleIntervalMs: Double?) {
    queue.async {
      self.labOverrides = LabOverrides(sampleIntervalMs: sampleIntervalMs)
    }
  }

  /// Lab mode only: the app's `performance.mark` / `performance.measure`, forwarded by the JS layer (see `labEvent` in the RN module).
  /// Queued behind setup, so marks the JS layer delivers right after init still reach the sink.
  func labEvent(name: String, kind: String, startMs: Double, durationMs: Double) {
    guard labEnabled else { return }
    queue.async {
      LabSink.shared.recordEvent(name: name, kind: kind, tm: startMs + durationMs, startMs: startMs, durationMs: durationMs)
    }
  }

  func recordLabMetric(_ entry: MargeloAnalyticsPerformanceEntry) {
    let tm = LabSink.nowMs()
    queue.async {
      LabSink.shared.recordEvent(name: entry.name, kind: "native", tm: tm, detail: entry.labMetricDetail())
    }
  }

  func setup(host: URL, apiKey: String, sampleIntervalMs: Double, enableBackgroundSampling: Bool, autoInjectFCP: Bool = true, enableTouchTracking: Bool = false) {
    if !labEnabled { ManualPerformanceEntries.shared.setEnabled(true) }
    queue.async {
      self.autoInjectFCP = autoInjectFCP
      if let lab = LabMode.resolve(overrides: self.labOverrides) {
        LabSink.shared.start(config: lab)
        if #available(iOS 18.0, *) { FrameCollector.shared.enable() }
        if autoInjectFCP { self.observeNativeFCPIfNeeded() }
        return
      }
      self.handleEarlyInitializationLocked()
      self.host = host
      self.apiKey = apiKey
      BackgroundTransport.shared.registerTaskIfNeeded(dataStore: self.dataStore, host: host, apiKey: apiKey)
      self.sampleIntervalMs = LabMode.clampNormalInterval(sampleIntervalMs)
      self.enableBackgroundSampling = enableBackgroundSampling
      self.ensureSession()
      self.requestUpload()
      AnalyticsLogger.i(
        "Setup received. sampleIntervalMs=\(Int(self.sampleIntervalMs)) backgroundSampling=\(enableBackgroundSampling) tokenPresent=\(!apiKey.isEmpty)"
      )
      if self.metricKitPeriodStart == .infinity {
        let now = Date().timeIntervalSince1970 * 1000
        self.metricKitPeriodStart = self.dataStore.collectionStartMs(now: now)
      }
      self.metricKitHitches.start()
      if #available(iOS 18.0, *) { FrameCollector.shared.enable() }
      self.startSampling()
      if autoInjectFCP {
        self.observeNativeFCPIfNeeded()
      }
      DispatchQueue.main.async {
        TouchTracker.shared.setEnabled(enableTouchTracking)
      }
    }
  }

  func withdrawConsent() {
    ManualPerformanceEntries.shared.setEnabled(false)
    queue.async {
      self.stopSampling()
      self.host = nil
      self.apiKey = nil
      self.autoInjectFCP = false
      self.metricKitHitches.stop()
      self.metricKitPeriodStart = .infinity
      self.runtimeMetricsProvider = nil
      BackgroundTransport.shared.cancelUploads()
      if #available(iOS 18.0, *) { FrameCollector.shared.disable() }
      DispatchQueue.main.async {
        TouchTracker.shared.setEnabled(false)
        self.pendingFCPView?.removeFromSuperview()
        self.pendingFCPView = nil
        self.observeFCPAfterActivation = nil
      }
      self.dataStore.discard()
      self.dataStore = DataStore()
      self.deviceInfo = nil
      self.sessionMetadata = nil
      self.sessionId = nil
      self.resetEnvironmentalMetricsState()
    }
  }

  func flushNow() {
    guard !labEnabled else { return }
    queue.async {
      guard self.apiKey != nil else {
        AnalyticsLogger.w("flushNow() skipped: setup() has not provided an API token yet.")
        return
      }
      AnalyticsLogger.i("flushNow() requested.")
      self.ensureSession()
      self.sealAndUpload()
    }
  }

  private func sealAndUpload() {
    flushToDisk(seal: true)
    requestUpload()
  }

  private func requestUpload() {
    guard let host, let apiKey else { return }
    BackgroundTransport.shared.requestUpload(dataStore: dataStore, host: host, apiKey: apiKey)
  }

  func readStoredPayloadFilesForDebug(completion: @escaping ([String: [[String: String]]]) -> Void) {
    queue.async {
      guard !self.labEnabled else {
        completion(["current": [], "pending": []])
        return
      }
      self.flushToDisk()
      completion(self.dataStore.readStoredPayloadFilesForDebug())
    }
  }

  func attemptRecordStartupTimingIfNeeded() {
    guard !labEnabled else { return }
    queue.async {
      self.recordStartupTimingIfNeeded()
    }
  }

  private func handleEarlyInitializationLocked() {
    guard !labEnabled else { return }
    if self.appStartEpochMs == 0 {
      self.appStartEpochMs = Int64(Date().timeIntervalSince1970 * 1000)
      AnalyticsLogger.i("Captured appStartEpochMs=\(self.appStartEpochMs)")
    }
    self.enableBatteryMonitoringIfNeeded()
    if self.sessionId == nil {
      self.sessionId = UUID().uuidString
      self.didRecordStartupTiming = false
      self.resetEnvironmentalMetricsState()
      AnalyticsLogger.i("Created sessionId=\(self.sessionId ?? "nil")")
    }
    let movedSessions = self.dataStore.promoteStaleCurrentSessions()
    if movedSessions > 0 {
      AnalyticsLogger.i("Promoted stale session files during early init: \(movedSessions)")
    }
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
    BackgroundTransport.shared.preRegisterTaskIfNeeded()
    AnalyticsLogger.d("Background upload task registration ensured.")
  }

  private func observeNativeFCPIfNeeded() {
    DispatchQueue.main.async {
      guard let window = Self.findKeyWindow() else { return }
      self.observeFirstContentfulPaint(in: window, source: "auto")
    }
  }

  // The host and marker are accessed on the main thread.
  func observeFirstContentfulPaint(in host: UIView, source: String) {
    guard !fcpCaptured, pendingFCPView?.superview !== host else { return }
    if StartupTiming.isPrewarmed && StartupTiming.launch == nil {
      observeFCPAfterActivation = { [weak host] in
        if let host { self.observeFirstContentfulPaint(in: host, source: source) }
      }
      return
    }
    let marker = MeasurementView(frame: .zero)
    marker.isUserInteractionEnabled = false
    marker.onFirstDrawnFinished = { [weak marker] timestampMs in
      marker?.removeFromSuperview()
      guard !self.fcpCaptured else { return }
      self.fcpCaptured = true
      let endUptimeMs = CACurrentMediaTime() * 1000
      self.queue.async {
        guard let start = StartupTiming.launch else { return }
        let durationMs = endUptimeMs - start.startUptimeMs
        // lab mode: the same two points as events on the device clock (skipped entirely in a normal build)
        if self.labEnabled {
          LabSink.shared.recordEvent(name: "app.launchStart", kind: "native", tm: start.startUptimeMs, detail: ["startType": start.startType.rawValue])
          LabSink.shared.recordEvent(name: "app.fcp", kind: "native", tm: endUptimeMs, startMs: start.startUptimeMs, durationMs: durationMs, detail: ["startType": start.startType.rawValue, "source": source])
          return
        }
        let entry = MargeloAnalyticsPerformanceEntry(
          name: "app.fcp",
          entryType: "measure",
          startTimeMs: timestampMs - durationMs,
          durationMs: durationMs,
          dimensions: ["fcpSource": source, "appStartType": start.startType.rawValue]
        )
        ManualPerformanceEntries.shared.record(entry: entry)
      }
    }
    pendingFCPView = marker
    host.addSubview(marker)
  }

  #if os(iOS)
  private static func findKeyWindow() -> UIWindow? {
    UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
      .flatMap { $0.windows }
      .first { $0.isKeyWindow }
  }
  #endif

  private func ensureSession() {
    if sessionId == nil {
      sessionId = UUID().uuidString
      sessionMetadata = nil
      didRecordStartupTiming = false
      resetEnvironmentalMetricsState()
      AnalyticsLogger.i("Created sessionId=\(sessionId ?? "nil")")
    }
    if deviceInfo == nil {
      var info = DeviceInfo.collect()
      info["appStartEpochMs"] = appStartEpochMs
      deviceInfo = info
      AnalyticsLogger.d("Device info captured for sessionId=\(sessionId ?? "nil")")
    }
    if sessionMetadata == nil {
      let metadata = runtimeMetricsProvider?.getMetadata() ?? [:]
      sessionMetadata = metadata.isEmpty ? nil : metadata
      if let sessionMetadata {
        AnalyticsLogger.d("Session metadata captured keyCount=\(sessionMetadata.count)")
      }
    }
    recordStartupTimingIfNeeded()
  }

  private func startSampling() {
    guard timer == nil else {
      AnalyticsLogger.d("Sampling already active.")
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

    let uploadTimer = DispatchSource.makeTimerSource(queue: queue)
    let interval = DispatchTimeInterval.seconds(60)
    uploadTimer.schedule(deadline: .now() + interval, repeating: interval)
    uploadTimer.setEventHandler { [weak self] in
      self?.sealAndUpload()
    }
    self.uploadTimer = uploadTimer
    uploadTimer.resume()
    AnalyticsLogger.i("Sampling started with intervalMs=\(Int(sampleIntervalMs))")
  }

  private func stopSampling() {
    timer?.cancel()
    timer = nil
    uploadTimer?.cancel()
    uploadTimer = nil
    AnalyticsLogger.i("Sampling stopped.")
  }

  private func collectAndBufferSample() {
    let store = dataStore
    getJSHeapInfoAsync { [weak self] jsHeapInfo in
      guard let self, self.dataStore === store, self.apiKey != nil else { return }

      let timestamp = Int64(Date().timeIntervalSince1970 * 1000)
      var memoryMetrics = MetricsCollector.collectMemory()
      for (key, value) in jsHeapInfo {
        memoryMetrics[key] = value
      }
      dataStore.addSample(type: "memory", timestamp: timestamp, metrics: memoryMetrics)
      dataStore.addSample(type: "cpu", timestamp: timestamp, metrics: MetricsCollector.collectCPU())
      bufferEnvironmentalSamples(timestamp: timestamp)
      AnalyticsLogger.d("Collected memory/cpu/env samples at ts=\(timestamp) sessionId=\(self.sessionId ?? "nil")")

      if timer != nil {
        flushToDisk()
      } else {
        sealAndUpload()
      }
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
      AnalyticsLogger.d("Runtime metrics provider unavailable. Continuing without JS heap info.")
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

  private func bufferFrames() {
    if #available(iOS 18.0, *) {
      let timestamp = Int64(Date().timeIntervalSince1970 * 1000)
      FrameCollector.shared.drain(into: dataStore, timestamp: timestamp)
    }
  }

  private func flushToDisk(seal: Bool = false) {
    guard apiKey != nil else { return }
    bufferFrames()
    let timestamp = Int64(Date().timeIntervalSince1970 * 1000)
    bufferRuntimePerformanceEntrySamples(timestamp: timestamp)
    bufferManualPerformanceEntrySamples(timestamp: timestamp)

    guard let sessionId, let deviceInfo else {
      AnalyticsLogger.d("flushToDisk() skipped: session or device info missing.")
      return
    }
    var metadata = sessionMetadata ?? [:]
    metadata["appStartType"] = StartupTiming.launch?.startType.rawValue
    dataStore.flushCurrentSessionToDisk(
      sessionId: sessionId,
      device: deviceInfo,
      sessionMetadata: metadata,
      seal: seal
    )
    AnalyticsLogger.d("flushToDisk() completed for sessionId=\(sessionId)")
  }

  private func recordStartupTimingIfNeeded() {
    guard apiKey != nil, !didRecordStartupTiming else {
      return
    }

    let rawStartupTiming = runtimeMetricsProvider?.getStartupTiming() ?? [:]
    guard !rawStartupTiming.isEmpty else {
      AnalyticsLogger.d("No startup timing metrics available.")
      return
    }

    var startupTimingMetrics: [String: Double] = [:]
    startupTimingMetrics.reserveCapacity(rawStartupTiming.count)
    for (key, value) in rawStartupTiming {
      startupTimingMetrics[key] = value.doubleValue
    }
    guard hasCompleteStartupTimingMetrics(startupTimingMetrics) else {
      return
    }

    if StartupTiming.isPrewarmed && StartupTiming.launch == nil { return }
    didRecordStartupTiming = true

    var dimensions: [String: String] = [:]
    appendAppStartTimeMetrics(&startupTimingMetrics, dimensions: &dimensions)
    StartupTiming.makeProcessRelative(&startupTimingMetrics, origin: StartupTiming.processStartUptimeMs)

    dataStore.addSample(
      type: "startup",
      timestamp: Int64(Date().timeIntervalSince1970 * 1000),
      metrics: startupTimingMetrics,
      dimensions: dimensions
    )
    AnalyticsLogger.d("Captured startup timing metrics keyCount=\(startupTimingMetrics.count)")
  }

  private func appendAppStartTimeMetrics(_ metrics: inout [String: Double], dimensions: inout [String: String]) {
    guard let rnEndTimeMs = metrics[startupTimingEndKey] else { return }

    guard let appStartInfo = StartupTiming.launch else {
      AnalyticsLogger.w("Cannot compute app start time: app start uptime not captured.")
      return
    }

    let startMs = appStartInfo.startUptimeMs
    metrics[appStartTimeTypeKey] = appStartInfo.startType.metricValue
    metrics[appStartTimeStartKey] = startMs
    let durationMs = rnEndTimeMs - startMs

    if durationMs < 0 {
      AnalyticsLogger.w(
        "Negative app start time computed (\(durationMs)ms). startMs=\(startMs) rnEndTimeMs=\(rnEndTimeMs) startType=\(appStartInfo.startType). Skipping."
      )
      return
    }

    metrics[appStartTimeKey] = durationMs
    metrics[appStartTimeEndKey] = rnEndTimeMs

    AnalyticsLogger.i(
      "App start time: \(durationMs)ms (type=\(appStartInfo.startType), startMs=\(startMs), endMs=\(rnEndTimeMs))"
    )
  }

  private func bufferRuntimePerformanceEntrySamples(timestamp: Int64) {
    let rawEntries = runtimeMetricsProvider?.drainPerformanceEntries() ?? []
    guard !rawEntries.isEmpty else {
      return
    }
    var bufferedCount = 0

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
      if entryType == "event" && entryName.hasPrefix("touch") {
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

      StartupTiming.makeProcessRelative(&metrics, origin: StartupTiming.processStartUptimeMs)
      guard metrics["performanceStartTimeMs"] != nil else { continue }
      let dimensions: [String: String] = [
        "entryType": entryType,
        "entryName": entryName,
      ]

      dataStore.addSample(
        type: "performance",
        timestamp: timestamp,
        metrics: metrics,
        dimensions: dimensions
      )
      bufferedCount += 1
    }
    AnalyticsLogger.d("Buffered runtime performance entries count=\(bufferedCount)")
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

      guard let sampleTime = entry.sampleTimestamp(drainedAt: timestamp) else { continue }
      dataStore.addSample(
        type: "performance",
        timestamp: sampleTime,
        metrics: metrics,
        dimensions: dimensions
      )
    }
    AnalyticsLogger.d("Buffered manual performance entries count=\(entries.count)")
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

  private func hasCompleteStartupTimingMetrics(_ metrics: [String: Double]) -> Bool {
    if metrics[startupTimingDurationKey] != nil {
      return true
    }
    return metrics[startupTimingStartKey] != nil && metrics[startupTimingEndKey] != nil
  }
}
