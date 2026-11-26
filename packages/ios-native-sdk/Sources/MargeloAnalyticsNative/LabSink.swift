import Foundation
import Darwin

// SPIKE 0.2 (throwaway): lab-mode sink. Batches 100 ms samples and POSTs them to <host>/lab/samples,
// and runs NTP-style pings against <host>/lab/ping. Host query: ?batch=<ms>&gz=0|1&ping=<ms>
final class LabSink {
  static let shared = LabSink()
  private let q = DispatchQueue(label: "lab.sink", qos: .userInteractive)
  private var base: URL?
  private var batchMs = 1000.0
  private var pingMs = 250.0
  private var seq = 0
  private var samples: [[String: Any]] = []
  private var pings: [[String: Double]] = []
  private var lastFlush = 0.0
  private var timer: DispatchSourceTimer?
  private var sampleTimer: DispatchSourceTimer?
  private let session: URLSession = {
    let c = URLSessionConfiguration.ephemeral
    c.httpShouldUsePipelining = true
    c.timeoutIntervalForRequest = 5
    c.waitsForConnectivity = false
    return URLSession(configuration: c)
  }()

  static func nowMs() -> Double { Double(clock_gettime_nsec_np(CLOCK_UPTIME_RAW)) / 1e6 }

  func start(host: URL) {
    q.async {
      guard self.base == nil, host.port == 7777 else { return }
      // host path "/b<batchMs>" e.g. http://ip:7777/b500
      let m = host.path.replacingOccurrences(of: "/", with: "")
      if m.hasPrefix("b"), let d = Double(m.dropFirst()) { self.batchMs = d }
      var b = URLComponents(url: host, resolvingAgainstBaseURL: false); b?.path = ""; b?.query = nil
      self.base = b?.url
      let t = DispatchSource.makeTimerSource(queue: self.q)
      t.schedule(deadline: .now(), repeating: .milliseconds(Int(self.pingMs)))
      t.setEventHandler { [weak self] in self?.ping() }
      self.timer = t; t.resume()
      let st = DispatchSource.makeTimerSource(queue: self.q)
      st.schedule(deadline: .now(), repeating: .milliseconds(100), leeway: .milliseconds(1))
      st.setEventHandler { [weak self] in
        let cpu = MetricsCollector.collectCPU()["cpuTotalTimeMs"] ?? 0
        let mem = MetricsCollector.collectMemory()["processMemoryFootprintBytes"] ?? 0
        self?.record(cpuTotalMs: cpu, footprint: mem)
      }
      self.sampleTimer = st; st.resume()
    }
  }

  var isActive: Bool { base != nil }

  func record(cpuTotalMs: Double, footprint: Double) {
    do {
      guard self.base != nil else { return }
      self.seq += 1
      self.samples.append(["seq": self.seq, "tm": LabSink.nowMs(), "tw": Date().timeIntervalSince1970 * 1000,
                           "cpu": cpuTotalMs, "mem": footprint])
      let now = LabSink.nowMs()
      if now - self.lastFlush >= self.batchMs { self.flush(now) }
    }
  }

  private func flush(_ now: Double) {
    lastFlush = now
    guard let base else { return }
    let body: [String: Any] = ["samples": samples, "pings": pings, "sendTm": now]
    samples.removeAll(); pings.removeAll()
    guard let data = try? JSONSerialization.data(withJSONObject: body) else { return }
    var r = URLRequest(url: base.appendingPathComponent("lab/samples"))
    r.httpMethod = "POST"
    r.setValue("application/json", forHTTPHeaderField: "Content-Type")
    r.httpBody = data
    session.dataTask(with: r) { _, _, err in if let err { NSLog("lab post err \(err)") } }.resume()
  }

  private func ping() {
    guard let base else { return }
    var r = URLRequest(url: base.appendingPathComponent("lab/ping"))
    r.httpMethod = "POST"
    r.httpBody = Data("{}".utf8)
    let t0 = LabSink.nowMs()
    session.dataTask(with: r) { data, _, _ in
      let t1 = LabSink.nowMs()
      guard let data, let j = try? JSONSerialization.jsonObject(with: data) as? [String: Any], let th = j["th"] as? Double else { return }
      self.q.async {
        self.pings.append(["t0": t0, "t1": t1, "th": th])
        if let b = j["batch"] as? Double { self.batchMs = b }
        if let u = j["base"] as? String, let url = URL(string: u), url != self.base { self.base = url }
      }
    }.resume()
  }
}
