import Foundation
import Darwin
#if os(iOS)
import UIKit
#endif

/// Lab-mode streamer. Only ever started by `AnalyticsSDK.setup` when `LabMode.resolve` returned a config
/// (build flag + lab host). Samples continuously on its own timer, buffers in memory, and talks to the
/// host over a dedicated protocol:
///
///   POST <host>/lab/samples  {"v":2,"samples":[{"seq","tm","cpuMs","memBytes"}],"pings":[{"t0","t1","th"}],
///                             "events":[{"name","kind","tm","start"?,"dur"?,"detail"?}]?,
///                             "states":[{"id","tag","tm","thermal",...}]?, "thermal": <0-3, now>,
///                             "clock":{"t0","t1","th","rtt","n"}?, "sendTm", "held"}
///   (v1, before `events`, is the same body without them.)
///   POST <host>/lab/ping     {} -> {"th": <host epoch ms>, "hold"?: <ms>}
///   GET  <host>/lab/control[?ack=<id>]  long poll, kept open and re-armed after every reply ->
///        {"id","cmd":"open","maxMs"} | {"id","cmd":"close"} | {"id","cmd":"snapshot","tag"} | {"id":0,"cmd":"noop"}
///
/// `snapshot` (outside windows only) collects the device state (`LabDeviceState`) on the main thread and buffers it as a `states` entry
/// carrying the command's `id` and `tag`. `thermal` rides every batch (a cheap read), so the host can poll it; a change of
/// `ProcessInfo.thermalState` is also an `app.thermal` event (`detail`: from, to), not a per-tick reading.
///
/// Control channel: `open` buffers (no network I/O but the idle control socket) for at most `maxMs`, and the re-arm that follows
/// carries `ack=<id>` so the host knows the window is really open. `close` flushes, pings (a short burst) and posts a batch with
/// `"drain": <id>`. A host without `/lab/control` (404) leaves the old paths (`hold` in a ping reply, `open`/`close` from JS).
///
/// Events (paint marks, app marks and measures) are buffered exactly like samples and ride the same batches, so they add no
/// network I/O inside a window. `tm` is when the event happened (a measure's end), on the same clock as the samples.
///
/// `tm`/`t0`/`t1`/`sendTm` are monotonic uptime ms (`CLOCK_UPTIME_RAW`). The device wall clock is never used.
/// Network I/O happens only while no measurement window is open (see `holdFlush` / `releaseFlush`).
final class LabSink {
  static let shared = LabSink()

  private let q = DispatchQueue(label: "com.margeloanalyticssdk.lab", qos: .userInteractive)
  private(set) var config: LabModeConfig?
  private var samples: [[String: Any]] = []
  private var events: [[String: Any]] = []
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
  private var holdDeadlineMs: Double?
  private var windowApiUsed = false
  private var burstRemaining = 0
  private var pendingHostHoldMs: Double?
  private let pingsPerGroup = 5
  private var drainId: Int?
  private var controlDisabled = false
  private var controlBackoffMs = 500.0
  private var controlNeedsRearm = false
  private var controlStarted = false
  private let maxBufferedSamples = 20_000
  private let maxBufferedEvents = 2_000
  private let maxBufferedStates = 50
  private lazy var session: URLSession = {
    let c = URLSessionConfiguration.ephemeral
    c.httpShouldUsePipelining = true
    c.httpMaximumConnectionsPerHost = 1
    c.timeoutIntervalForRequest = 5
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
  func recordEvent(name: String, kind: String, tm: Double, startMs: Double? = nil, durationMs: Double? = nil, detail: [String: String]? = nil) {
    q.async {
      guard self.config != nil else { return }
      var e: [String: Any] = ["name": name, "kind": kind, "tm": tm]
      if let startMs { e["start"] = startMs }
      if let durationMs { e["dur"] = durationMs }
      if let detail, !detail.isEmpty { e["detail"] = detail }
      if self.events.count >= self.maxBufferedEvents { self.events.removeFirst(self.events.count - self.maxBufferedEvents + 1) }
      self.events.append(e)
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
    let from = LabDeviceState.thermalName(LabDeviceState.thermalRaw(lastThermal))
    lastThermal = now
    let to = LabDeviceState.thermalName(LabDeviceState.thermalRaw(now))
    let tm = LabSink.nowMs()
    if events.count >= maxBufferedEvents { events.removeFirst(events.count - maxBufferedEvents + 1) }
    events.append(["name": LabSink.thermalEvent, "kind": "native", "tm": tm, "detail": ["from": from, "to": to]])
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

  /// Open a measurement window: keep sampling but do no network I/O until `releaseFlush()` or `maxMs` elapse.
  func holdFlush(maxMs: Double) { q.async { self.holdFlush(maxMs: maxMs, inQueue: true) } }

  private func holdFlush(maxMs: Double, inQueue: Bool) {
    guard config != nil else { return }
    windowApiUsed = true
    let capped = min(max(maxMs, 0), LabMode.maxHoldMs)
    holdDeadlineMs = LabSink.nowMs() + capped
  }

  /// Close the window: flush everything buffered, then run a ping burst.
  func releaseFlush() {
    q.async { self.release() }
  }

  // MARK: - Sampling (q)

  private func tick() {
    guard let config else { return }
    let now = LabSink.nowMs()
    var sample: [String: Any] = ["seq": seq + 1, "tm": now]
    if config.metrics.contains(.cpu), let cpu = MetricsCollector.collectCumulativeCPUTimeMs() { sample["cpuMs"] = cpu }
    if config.metrics.contains(.memory), let mem = MetricsCollector.collectPhysFootprintBytes() { sample["memBytes"] = mem }
    seq += 1
    if samples.count >= maxBufferedSamples { samples.removeFirst(samples.count - maxBufferedSamples + 1) }
    samples.append(sample)
    recordFrames(now)

    if let deadline = holdDeadlineMs {
      if now >= deadline { release() }
      return
    }
    if burstRemaining == 0, now - lastFlushMs >= config.flushIntervalMs - 1 {
      flush(now)
      if !windowApiUsed { sendPing() } // continuous mode: one ping per flush
    }
  }

  /// Frames committed since the previous tick, as one `app.frames` event spanning that interval (`start`..`tm`, `dur`). iOS 18+ (UIUpdateLink).
  private func recordFrames(_ now: Double) {
    let start = lastFramesMs
    lastFramesMs = now
    guard #available(iOS 18.0, *), let detail = FrameCollector.shared.drainLab() else { return }
    if events.count >= maxBufferedEvents { events.removeFirst(events.count - maxBufferedEvents + 1) }
    events.append(["name": LabSink.framesEvent, "kind": "native", "tm": now, "start": start, "dur": now - start, "detail": detail])
  }

  private func release() {
    guard config != nil, holdDeadlineMs != nil else { return }
    holdDeadlineMs = nil
    flush(LabSink.nowMs())
    burstRemaining = pingsPerGroup
    sendPing()
    if controlNeedsRearm { armControl(ack: nil) }
  }

  // MARK: - Control channel (q)

  private func armControl(ack: Int?) {
    guard let config, !controlDisabled else { return }
    if holdDeadlineMs != nil && ack == nil { controlNeedsRearm = true; return } // no reconnects inside a window
    controlNeedsRearm = false
    controlStarted = true
    var comps = URLComponents(url: config.host.appendingPathComponent("lab/control"), resolvingAgainstBaseURL: false)
    if let ack { comps?.queryItems = [URLQueryItem(name: "ack", value: String(ack))] }
    guard let url = comps?.url else { return }
    controlSession.dataTask(with: url) { [weak self] data, resp, err in
      guard let self else { return }
      self.q.async { self.controlReply(data: data, status: (resp as? HTTPURLResponse)?.statusCode, failed: err != nil) }
    }.resume()
  }

  private func controlReply(data: Data?, status: Int?, failed: Bool) {
    if status == 404 || status == 405 { controlDisabled = true; return } // host predates the control channel: stay on holds
    guard !failed, status == 200, let data, let j = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let cmd = j["cmd"] as? String else {
      let delay = controlBackoffMs
      controlBackoffMs = min(controlBackoffMs * 2, 5000)
      q.asyncAfter(deadline: .now() + .milliseconds(Int(delay))) { self.armControl(ack: nil) }
      return
    }
    controlBackoffMs = 500
    let id = (j["id"] as? Int) ?? 0
    switch cmd {
    case "open":
      let maxMs = (j["maxMs"] as? Double) ?? LabMode.maxHoldMs
      holdFlush(maxMs: maxMs, inQueue: true)
      armControl(ack: id) // confirms the window is open; the next request after this is the idle poll
    case "snapshot":
      let tag = (j["tag"] as? String) ?? "snapshot"
      snapshotState(id: id, tag: tag) { self.armControl(ack: id) }
    case "close":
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
    holdDeadlineMs = nil
    if burstRemaining > 0 { return } // a release is already pinging: its final batch carries `drain`
    burstRemaining = pingsPerGroup // set first so the buffer flush below is not tagged as the drain
    flush(LabSink.nowMs())
    sendPing()
  }

  // MARK: - Transport (q)

  private func flush(_ now: Double) {
    guard let config else { return }
    lastFlushMs = now
    if samples.isEmpty && pings.isEmpty && events.isEmpty && states.isEmpty && bestClock == nil { return }
    var body: [String: Any] = ["v": 2, "samples": samples, "pings": pings, "sendTm": now, "held": holdDeadlineMs != nil,
                               "thermal": LabDeviceState.thermalRaw(ProcessInfo.processInfo.thermalState)]
    if !events.isEmpty { body["events"] = events }
    if !states.isEmpty { body["states"] = states }
    if let bestClock { body["clock"] = bestClock }
    if burstRemaining == 0, let drainId { body["drain"] = drainId }
    samples.removeAll(keepingCapacity: true)
    events.removeAll(keepingCapacity: true)
    states.removeAll(keepingCapacity: true)
    pings.removeAll(keepingCapacity: true)
    bestClock = nil
    post("lab/samples", body: body, host: config.host) { _ in }
  }

  private func sendPing() {
    guard let config else { return }
    let t0 = LabSink.nowMs()
    post("lab/ping", body: [:], host: config.host) { [weak self] data in
      let t1 = LabSink.nowMs()
      guard let self else { return }
      self.q.async {
        if let data, let j = try? JSONSerialization.jsonObject(with: data) as? [String: Any], let th = j["th"] as? Double {
          self.recordPing(t0: t0, t1: t1, th: th)
          if let hold = j["hold"] as? Double, hold > 0 { self.pendingHostHoldMs = hold }
        }
        self.advanceBurst()
      }
    }
  }

  private func recordPing(t0: Double, t1: Double, th: Double) {
    pings.append(["t0": t0, "t1": t1, "th": th])
    group.append((t0, t1, th))
    guard group.count >= pingsPerGroup, let best = group.min(by: { ($0.t1 - $0.t0) < ($1.t1 - $1.t0) }) else { return }
    bestClock = ["t0": best.t0, "t1": best.t1, "th": best.th, "rtt": best.t1 - best.t0, "n": Double(group.count)]
    group.removeAll(keepingCapacity: true)
  }

  private func advanceBurst() {
    if burstRemaining > 0 {
      burstRemaining -= 1
      if burstRemaining > 0 { sendPing(); return }
      flush(LabSink.nowMs()) // deliver the pings / best clock
      if drainId != nil { drainId = nil }
    }
    if let hold = pendingHostHoldMs {
      pendingHostHoldMs = nil
      holdFlush(maxMs: hold, inQueue: true)
    }
  }

  private func post(_ path: String, body: [String: Any], host: URL, completion: @escaping (Data?) -> Void) {
    guard let data = try? JSONSerialization.data(withJSONObject: body) else { completion(nil); return }
    var r = URLRequest(url: host.appendingPathComponent(path))
    r.httpMethod = "POST"
    r.setValue("application/json", forHTTPHeaderField: "Content-Type")
    r.httpBody = data
    session.dataTask(with: r) { data, _, err in
      if err != nil { completion(nil) } else { completion(data) }
    }.resume()
  }
}
