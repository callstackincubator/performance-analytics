import Foundation
import Darwin
#if os(iOS)
import UIKit
#endif

/// Lab-mode streamer. Only ever started by `AnalyticsSDK.setup` when `LabMode.resolve` returned a config
/// (build flag + lab host). Samples continuously on its own timer, buffers in memory, and talks to the
/// host over a dedicated protocol:
///
///   POST <host>/lab/samples  {"v":2,"batchId":<uuid>,"samples":[{"seq","tm","cpuMs","memBytes"}],"pings":[{"t0","t1","th"}],
///                             "events":[{"name","kind","tm","start"?,"dur"?,"detail"?}]?,
///                             "lostEvents":{"count","from","to"}?, "states":[{"id","tag","tm","thermal",...}]?, "thermal": <0-3, now>,
///                             "clock":{"t0","t1","th","rtt","n"}?, "sendTm", "held"}
///   (v1, before `events`, is the same body without them.)
///   POST <host>/lab/retry    same payload and ID. Older hosts reject retries instead of double-counting.
///   POST <host>/lab/ping     {} -> {"th": <host epoch ms>}
///   GET  <host>/lab/control?reconnectMs&deliveryMs[&ack=<id>]  long poll, kept open and re-armed after every reply ->
///        {"id","cmd":"open","maxMs"} | {"id","cmd":"close"} | {"id","cmd":"snapshot","tag"} | {"id":0,"cmd":"noop"}
///
/// `snapshot` (outside windows only) collects the device state (`LabDeviceState`) on the main thread and buffers it as a `states` entry
/// carrying the command's `id` and `tag`. `thermal` rides every batch (a cheap read), so the host can poll it; a change of
/// `ProcessInfo.thermalState` is also an `app.thermal` event (`detail`: from, to), not a per-tick reading.
///
/// Control channel: `open` buffers (no network I/O but the idle control socket) for at most `maxMs`, and the re-arm that follows
/// carries `ack=<id>` so the host knows the window is really open. `close` takes a last sample, so the window ends before the SDK's own
/// network work, then flushes, pings (a short burst) and posts a batch with `"drain": <id>`. Windows come only from these commands. The
/// poll is re-armed whenever it ends, even inside a window, so a dropped poll never strands the host's `close`; a host without
/// `/lab/control` (404) is not polled again. Each poll tells the host this SDK's own limits, so it knows how long to wait: `reconnectMs`
/// until the next poll after a failure, `deliveryMs` for one batch.
///
/// Events (paint marks, app marks and measures) are buffered exactly like samples and ride the same batches, so they add no
/// network I/O inside a window. `tm` is when the event happened (a measure's end), on the same clock as the samples. `lostEvents` says how
/// many never reached the host, and between which event times (see `LabEventBuffer`).
///
/// `tm`/`t0`/`t1`/`sendTm` are monotonic uptime ms (`CLOCK_UPTIME_RAW`). The device wall clock is never used.
/// Network I/O happens only while no measurement window is open.
final class LabSink {
  static let shared = LabSink()

  private let q = DispatchQueue(label: "com.margeloanalyticssdk.lab", qos: .userInteractive)
  private(set) var config: LabModeConfig?
  private var samples: [[String: Any]] = []
  private var events = LabEventBuffer(capacity: 2_000)
  private var states: [[String: Any]] = []
  private let networkPath = LabNetworkPath()
  private var lastThermal = ProcessInfo.processInfo.thermalState
  private var thermalObserver: NSObjectProtocol?
  private var pings: [[String: Double]] = []
  private var group: [(t0: Double, t1: Double, th: Double)] = []
  private var bestClock: [String: Double]?
  private var seq = 0
  private var lastFlushMs = 0.0
  private var lastFramesMs = 0.0
  private var sampleTimer: DispatchSourceTimer?
  private var window = LabWindow()
  private var expiry: DispatchWorkItem?
  private var drainId: Int?
  private var controlDisabled = false
  private var controlBackoffMs = LabSink.controlBackoffMinMs
  private static let controlBackoffMinMs = 500
  private static let controlBackoffMaxMs = 5000
  private static let requestTimeoutMs = 5000
  private let maxBufferedSamples = 20_000
  private let maxBufferedStates = 50
  private lazy var session: URLSession = {
    let c = URLSessionConfiguration.ephemeral
    c.httpShouldUsePipelining = true
    c.httpMaximumConnectionsPerHost = 1
    c.timeoutIntervalForRequest = Double(LabSink.requestTimeoutMs) / 1000
    c.waitsForConnectivity = false
    return URLSession(configuration: c)
  }()

  /// Long-poll session: the request timeout outlasts the host's 20 s keep-alive, and nothing here shares the 5 s data-path timeout.
  private lazy var controlSession: URLSession = {
    let c = URLSessionConfiguration.ephemeral
    c.timeoutIntervalForRequest = 60
    c.timeoutIntervalForResource = 3600
    c.waitsForConnectivity = false
    c.httpMaximumConnectionsPerHost = 1
    return URLSession(configuration: c)
  }()

  /// Event of a thermal state change (`detail`: from, to as names).
  static let thermalEvent = "app.thermal"

  /// Event of the frames committed in one sample interval (`detail`: frames, late, hitchMs, overrunMs, worstOverrunMs).
  static let framesEvent = "app.frames"

  static func nowMs() -> Double { Double(clock_gettime_nsec_np(CLOCK_UPTIME_RAW)) / 1e6 }

  static func areFinite(_ times: Double?...) -> Bool { times.allSatisfy { $0?.isFinite ?? true } }

  var isActive: Bool { q.sync { config != nil } }

  func start(config: LabModeConfig) {
    q.async {
      guard self.config == nil else { return }
      self.config = config
      self.lastFlushMs = LabSink.nowMs()
      self.lastFramesMs = self.lastFlushMs
      if #available(iOS 18.0, *) { FrameCollector.shared.setLab(enabled: true) }
      let t = DispatchSource.makeTimerSource(queue: self.q)
      t.schedule(deadline: .now(), repeating: .nanoseconds(Int(config.sampleIntervalMs * 1_000_000)), leeway: .milliseconds(1))
      t.setEventHandler { [weak self] in self?.tick() }
      self.sampleTimer = t
      t.resume()
      self.armControl(ack: nil)
      self.startDeviceState(screenAwake: config.screenAwake)
      AnalyticsLogger.i("Lab sink started intervalMs=\(Int(config.sampleIntervalMs)) host=\(config.host)")
    }
  }

  /// Buffers an event for the next batch; no I/O. `tm` is the event time (a measure's end) in uptime ms. Ignored when lab mode is off.
  /// `kind` is `native` (SDK-owned), `mark` or `measure` (the app's `performance.mark` / `performance.measure`).
  /// An event with a NaN or infinite time is dropped: `JSONSerialization` raises an Objective-C exception on one, which Swift cannot catch.
  func recordEvent(name: String, kind: String, tm: Double, startMs: Double? = nil, durationMs: Double? = nil, detail: [String: String]? = nil) {
    guard LabSink.areFinite(tm, startMs, durationMs) else { return }
    q.async {
      guard self.config != nil else { return }
      var e: [String: Any] = ["name": name, "kind": kind, "tm": tm]
      if let startMs { e["start"] = startMs }
      if let durationMs { e["dur"] = durationMs }
      if let detail, !detail.isEmpty { e["detail"] = detail }
      self.events.append(e, tm: tm)
    }
  }

  // MARK: - Device state (q)

  private func startDeviceState(screenAwake: Bool) {
    networkPath.start()
    lastThermal = ProcessInfo.processInfo.thermalState
    thermalObserver = NotificationCenter.default.addObserver(forName: ProcessInfo.thermalStateDidChangeNotification, object: nil, queue: nil) { [weak self] _ in
      self?.q.async { self?.thermalChanged() }
    }
    #if os(iOS)
    if screenAwake {
      // only on request: without it the app's own idle-timer setting stays as it is
      DispatchQueue.main.async { UIApplication.shared.isIdleTimerDisabled = true }
    }
    #endif
  }

  private func thermalChanged() {
    let now = ProcessInfo.processInfo.thermalState
    guard now != lastThermal, config != nil else { return }
    let from = LabDeviceState.thermalName(MetricsCollector.thermalLevel(lastThermal))
    lastThermal = now
    let to = LabDeviceState.thermalName(MetricsCollector.thermalLevel(now))
    let tm = LabSink.nowMs()
    events.append(["name": LabSink.thermalEvent, "kind": "native", "tm": tm, "detail": ["from": from, "to": to]], tm: tm)
  }

  /// Collects the device state on the main thread (UIKit state), then buffers it for the next batch. `completion` runs on `q`.
  private func snapshotState(id: Int, tag: String, completion: @escaping () -> Void) {
    let net = networkPath.current
    DispatchQueue.main.async {
      let state = LabDeviceState.collect(network: net)
      self.q.async {
        if self.states.count >= self.maxBufferedStates { self.states.removeFirst() }
        self.states.append(state.wire(tm: LabSink.nowMs(), id: id, tag: tag))
        completion()
      }
    }
  }

  private func hold(_ maxMs: Double) {
    guard config != nil else { return }
    let duration = window.open(now: LabSink.nowMs(), maxMs: maxMs)
    expiry?.cancel()
    let work = DispatchWorkItem { [weak self] in self?.release() }
    expiry = work
    q.asyncAfter(deadline: .now() + duration / 1000, execute: work)
    drainId = nil
    group.removeAll(keepingCapacity: true)
  }

  // MARK: - Sampling (q)

  private func tick() {
    guard let config else { return }
    if window.expired(now: LabSink.nowMs()) {
      release()
      return
    }
    let now = takeSample(config)
    if now - lastFlushMs >= config.flushIntervalMs - 1 {
      window.periodicFlush()
      sendNext()
    }
  }

  /// Buffers the CPU, memory and frames up to now. Returns the time of the sample.
  @discardableResult
  private func takeSample(_ config: LabModeConfig) -> Double {
    let now = LabSink.nowMs()
    seq += 1
    let sample = config.sample(seq: seq, now: now, cpu: MetricsCollector.collectCumulativeCPUTimeMs,
                               memory: MetricsCollector.collectFootprintBytes)
    if samples.count >= maxBufferedSamples { samples.removeFirst(samples.count - maxBufferedSamples + 1) }
    samples.append(sample)
    recordFrames(now)
    return now
  }

  /// Frames committed since the previous sample, as one `app.frames` event spanning that interval (`start`..`tm`, `dur`). iOS 18+ (UIUpdateLink).
  private func recordFrames(_ now: Double) {
    let start = lastFramesMs
    lastFramesMs = now
    guard #available(iOS 18.0, *), let detail = FrameCollector.shared.drainLab() else { return }
    events.append(["name": LabSink.framesEvent, "kind": "native", "tm": now, "start": start, "dur": now - start, "detail": detail], tm: now)
  }

  private func release() {
    guard let config, window.held else { return }
    takeSample(config)
    closeWindow()
  }

  // MARK: - Control channel (q)

  static func controlQuery(ack: Int?) -> [URLQueryItem] {
    var items = [
      URLQueryItem(name: "reconnectMs", value: String(controlBackoffMaxMs + requestTimeoutMs)),
      URLQueryItem(name: "deliveryMs", value: String(LabWindow.deliveryMs(postTimeoutMs: requestTimeoutMs))),
    ]
    if let ack { items.append(URLQueryItem(name: "ack", value: String(ack))) }
    return items
  }

  private func armControl(ack: Int?) {
    guard let config, !controlDisabled else { return }
    var comps = URLComponents(url: config.host.appendingPathComponent("lab/control"), resolvingAgainstBaseURL: false)
    comps?.queryItems = LabSink.controlQuery(ack: ack)
    guard let url = comps?.url else { return }
    controlSession.dataTask(with: url) { [weak self] data, resp, err in
      guard let self else { return }
      self.q.async { self.controlReply(data: data, status: (resp as? HTTPURLResponse)?.statusCode, failed: err != nil, ack: ack) }
    }.resume()
  }

  /// `ack` is what the finished poll carried: a failed poll may not have delivered it, so the next one carries it again.
  private func controlReply(data: Data?, status: Int?, failed: Bool, ack: Int?) {
    if status == 404 || status == 405 { controlDisabled = true; return } // host has no control channel: nothing to poll
    guard let config, !failed, status == 200, let data, let j = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let cmd = j["cmd"] as? String else {
      let delay = controlBackoffMs
      controlBackoffMs = min(controlBackoffMs * 2, LabSink.controlBackoffMaxMs)
      q.asyncAfter(deadline: .now() + .milliseconds(delay)) { self.armControl(ack: ack) }
      return
    }
    controlBackoffMs = LabSink.controlBackoffMinMs
    let id = (j["id"] as? Int) ?? 0
    switch cmd {
    case "open":
      let maxMs = (j["maxMs"] as? Double) ?? LabMode.maxHoldMs
      hold(maxMs)
      armControl(ack: id) // confirms the window is open; the next request after this is the idle poll
    case "snapshot":
      let tag = (j["tag"] as? String) ?? "snapshot"
      snapshotState(id: id, tag: tag) { self.armControl(ack: id) }
    case "close":
      // the host reads the window's CPU up to its first sample after the end: take it before any of the work below
      takeSample(config)
      drainId = id
      armControl(ack: id) // before the burst, so no control I/O lands in the flush window of the host
      closeWindow()
    default:
      armControl(ack: nil)
    }
  }

  /// Host-initiated close: flush, ping burst, and a final batch tagged with `drain`. Works whether or not the hold still runs.
  private func closeWindow() {
    guard config != nil else { return }
    expiry?.cancel()
    expiry = nil
    window.close()
    sendNext()
  }

  // MARK: - Transport (q)

  private func sendNext() {
    guard let config else { return }
    switch window.takePost() {
    case .samples: flush(host: config.host, drain: nil)
    case .retry(let data): sendBatch(data, path: "lab/retry", host: config.host)
    case .ping: sendPing(host: config.host)
    case .drain:
      flush(host: config.host, drain: drainId)
      drainId = nil
    case nil: break
    }
  }

  private func flush(host: URL, drain: Int?) {
    lastFlushMs = LabSink.nowMs()
    var body: [String: Any] = ["v": 2, "batchId": UUID().uuidString, "samples": samples, "pings": pings, "sendTm": lastFlushMs, "held": window.held,
                               "thermal": MetricsCollector.thermalLevel(ProcessInfo.processInfo.thermalState)]
    let (recorded, lost) = events.takeAll()
    if !recorded.isEmpty { body["events"] = recorded }
    if let lost { body["lostEvents"] = lost.wire }
    if !states.isEmpty { body["states"] = states }
    if let bestClock { body["clock"] = bestClock }
    if let drain { body["drain"] = drain }
    let data: Data
    do {
      data = try JSONSerialization.data(withJSONObject: body)
    } catch {
      window.abortBatch()
      events.batchLost()
      AnalyticsLogger.e("Lab batch encoding failed. Window invalidated.", error: error)
      return
    }
    samples.removeAll(keepingCapacity: true)
    states.removeAll(keepingCapacity: true)
    pings.removeAll(keepingCapacity: true)
    bestClock = nil
    sendBatch(data, path: "lab/samples", host: host)
  }

  private func sendBatch(_ data: Data, path: String, host: URL) {
    post(path, data: data, host: host) { [weak self] reply in
      guard let self else { return }
      self.q.async {
        guard reply != nil else {
          guard let delay = self.window.retryDelayMs(body: data) else {
            self.events.batchLost()
            AnalyticsLogger.e("Lab batch delivery failed after three attempts.")
            self.sendNext()
            return
          }
          self.q.asyncAfter(deadline: .now() + .milliseconds(delay)) {
            self.window.retryReady()
            self.sendNext()
          }
          return
        }
        _ = self.window.completePost()
        self.sendNext()
      }
    }
  }

  private func sendPing(host: URL) {
    let t0 = LabSink.nowMs()
    post("lab/ping", data: Data("{}".utf8), host: host) { [weak self] data in
      let t1 = LabSink.nowMs()
      guard let self else { return }
      self.q.async {
        if self.window.completePost(), let data, let j = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           let th = j["th"] as? Double {
          self.recordPing(t0: t0, t1: t1, th: th)
        }
        self.sendNext()
      }
    }
  }

  private func recordPing(t0: Double, t1: Double, th: Double) {
    pings.append(["t0": t0, "t1": t1, "th": th])
    group.append((t0, t1, th))
    guard group.count >= LabWindow.pingsPerGroup, let best = group.min(by: { ($0.t1 - $0.t0) < ($1.t1 - $1.t0) }) else { return }
    bestClock = ["t0": best.t0, "t1": best.t1, "th": best.th, "rtt": best.t1 - best.t0, "n": Double(group.count)]
    group.removeAll(keepingCapacity: true)
  }

  private func post(_ path: String, data: Data, host: URL, completion: @escaping (Data?) -> Void) {
    var r = URLRequest(url: host.appendingPathComponent(path))
    r.httpMethod = "POST"
    r.setValue("application/json", forHTTPHeaderField: "Content-Type")
    r.httpBody = data
    session.dataTask(with: r) { data, response, error in
      let status = (response as? HTTPURLResponse)?.statusCode
      guard error == nil, let status, (200...299).contains(status) else {
        AnalyticsLogger.w("Lab POST failed. path=\(path) status=\(String(describing: status))", error: error)
        completion(nil)
        return
      }
      completion(data ?? Data())
    }.resume()
  }
}
