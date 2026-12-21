import Foundation

/// Owned by the sampler queue. Only one data POST can leave the bounded buffers at a time.
struct LabWindow {
  enum Post: Equatable { case samples, ping, drain, retry(Data) }

  static let pingsPerGroup = 5
  private var deadline: Double?
  private var hasOpened = false
  private var pending: Post?
  private var remaining = 0
  private var inFlight = false
  private var stale = false

  private var failed = false
  var recovering: Bool { failed && hasOpened }
  private var retries = 0
  private var retryBody: Data?

  var burstActive: Bool { remaining > 0 || pending == .drain }
  var held: Bool { deadline != nil }

  @discardableResult
  mutating func open(now: Double, maxMs: Double) -> Double {
    hasOpened = true
    failed = false
    let duration = min(max(0, maxMs), LabMode.maxHoldMs)
    deadline = now + duration
    pending = nil
    remaining = 0
    stale = inFlight
    return duration
  }

  /// An open acknowledgement must leave even while we suppress idle control reconnects.
  func deferControl(ack: Int?) -> Bool { held && ack == nil }

  func expired(now: Double) -> Bool { deadline.map { now >= $0 } ?? false }

  mutating func close() {
    // A host close can follow automatic expiry while its drain is still pending.
    deadline = nil
    guard !failed, !burstActive else { return }
    remaining = Self.pingsPerGroup
    pending = .samples
    stale = inFlight
  }

  mutating func periodicFlush() {
    guard !held, !inFlight, pending == nil else { return }
    // A failed window cannot drain, but a ping-only host must still be able to start the next one.
    pending = recovering ? .ping : .samples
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
    guard retries < 2 else {
      abortBatch()
      return nil
    }
    retryBody = body
    defer { retries += 1 }
    return 100 << retries
  }

  mutating func retryReady() {
    inFlight = false
  }

  mutating func abortBatch() {
    _ = completePost()
    failed = true
    pending = nil
    remaining = 0
  }

  /// A late reply frees capacity but its clock sample and hold belong to a previous window.
  mutating func completePost() -> Bool {
    inFlight = false
    retryBody = nil
    retries = 0
    defer { stale = false }
    return !stale
  }
}
