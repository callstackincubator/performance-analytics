/// Owned by the sampler queue. Only one data POST can leave the bounded buffers at a time.
struct LabWindow {
  enum Post { case samples, ping, drain }

  static let pingsPerGroup = 5
  private var deadline: Double?
  private var continuous = true
  private var pending: Post?
  private var remaining = 0
  private var inFlight = false
  private var stale = false

  var burstActive: Bool { remaining > 0 || pending == .drain }
  var held: Bool { deadline != nil }

  @discardableResult
  mutating func open(now: Double, maxMs: Double) -> Double {
    continuous = false
    let duration = min(max(0, maxMs), LabMode.maxHoldMs)
    deadline = now + duration
    pending = nil
    remaining = 0
    stale = inFlight
    return duration
  }

  func expired(now: Double) -> Bool { deadline.map { now >= $0 } ?? false }

  mutating func close() {
    // A host close can follow automatic expiry while its drain is still pending.
    guard !burstActive else { return }
    deadline = nil
    remaining = Self.pingsPerGroup
    pending = .samples
    stale = inFlight
  }

  mutating func periodicFlush() {
    if !held && !inFlight && pending == nil { pending = .samples }
  }

  mutating func takePost() -> Post? {
    guard !held, !inFlight, let post = pending else { return nil }
    inFlight = true
    switch post {
    case .samples:
      pending = remaining > 0 || continuous ? .ping : nil
    case .ping where remaining > 0:
      remaining -= 1
      pending = remaining > 0 ? .ping : .drain
    case .ping, .drain:
      pending = nil
    }
    return post
  }

  /// A late reply frees capacity but its clock sample and hold belong to a previous window.
  mutating func completePost() -> Bool {
    inFlight = false
    defer { stale = false }
    return !stale
  }
}
