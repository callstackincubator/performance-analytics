import Foundation

/// The lab events waiting for the next batch, from every producer. It holds the newest `capacity`; the ones it dropped to do so are
/// counted and reported with the batch, so the host can reject a window that is missing some.
struct LabEventBuffer {
  /// Dropped events: how many, and the device time (uptime ms) of the first and the last.
  struct Lost: Equatable {
    var count: Int
    var from: Double
    var to: Double

    var wire: [String: Any] { ["count": count, "from": from, "to": to] }
  }

  private let capacity: Int
  private var events: [(tm: Double, wire: [String: Any])] = []
  private var lost: Lost?

  init(capacity: Int) { self.capacity = capacity }

  mutating func append(_ event: [String: Any], tm: Double) {
    if events.count == capacity { recordLost(events.removeFirst().tm) }
    events.append((tm, event))
  }

  /// Everything since the last call. Empties the buffer.
  mutating func takeAll() -> (events: [[String: Any]], lost: Lost?) {
    defer {
      events.removeAll(keepingCapacity: true)
      lost = nil
    }
    return (events.map(\.wire), lost)
  }

  /// Producers run on different threads, so events are not strictly in time order.
  private mutating func recordLost(_ tm: Double) {
    guard let l = lost else {
      lost = Lost(count: 1, from: tm, to: tm)
      return
    }
    lost = Lost(count: l.count + 1, from: min(l.from, tm), to: max(l.to, tm))
  }
}
