import Foundation

/// Owned by the sampler queue. Only one data POST can leave the bounded buffers at a time.
struct LabWindow {
  enum Post: Equatable { case samples, ping, drain, retry(Data) }

  static let pingsPerGroup = 5
  private static let retryDelaysMs = [100, 200]

  /// The longest one batch can take to arrive: every attempt times out but the last one succeeds just in time.
  static func deliveryMs(postTimeoutMs: Int) -> Int { (retryDelaysMs.count + 1) * postTimeoutMs + retryDelaysMs.reduce(0, +) }

  private var deadline: Double?
  private var pending: Post?
  private var remaining = 0
  private var inFlight = false
  private var stale = false

  /// The last window lost a batch: its close must not acknowledge a drain. Cleared by the next `open`.
  private var failed = false
  private var retries = 0
  private var retryBody: Data?

  var burstActive: Bool { remaining > 0 || pending == .drain }
  var held: Bool { deadline != nil }

  @discardableResult
  mutating func open(now: Double, maxMs: Double) -> Double {
    failed = false
    let duration = min(max(0, maxMs), LabMode.maxHoldMs)
    deadline = now + duration
    pending = nil
    remaining = 0
    stale = inFlight || retryBody != nil
    return duration
  }

  func expired(now: Double) -> Bool { deadline.map { now >= $0 } ?? false }

  mutating func close() {
    // A host close can follow automatic expiry while its drain is still pending.
    deadline = nil
    guard !failed, !burstActive else { return }
    remaining = Self.pingsPerGroup
    pending = .samples
  }

  mutating func periodicFlush() {
    guard !held, !inFlight, pending == nil else { return }
    pending = .samples
  }

  mutating func takePost() -> Post? {
    guard !held, !inFlight else { return nil }
    if let retryBody {
      inFlight = true
      return .retry(retryBody)
    }
    guard let post = pending else { return nil }
    inFlight = true
    switch post {
    case .samples:
      pending = .ping
    case .ping where remaining > 0:
      remaining -= 1
      pending = remaining > 0 ? .ping : .drain
    case .ping, .drain, .retry:
      pending = nil
    }
    return post
  }

  /// Reserve the in-flight slot throughout backoff. A failed window must never acknowledge its drain.
  mutating func retryDelayMs(body: Data) -> Int? {
    guard retries < Self.retryDelaysMs.count else {
      abortBatch()
      return nil
    }
    retryBody = body
    defer { retries += 1 }
    return Self.retryDelaysMs[retries]
  }

  mutating func retryReady() {
    inFlight = false
  }

  mutating func abortBatch() {
    guard completePost() else { return }
    failed = true
    pending = nil
    remaining = 0
  }

  /// A late reply frees capacity but its clock sample belongs to a previous window.
  mutating func completePost() -> Bool {
    inFlight = false
    retryBody = nil
    retries = 0
    defer { stale = false }
    return !stale
  }
}
