import Foundation

/// The lab events waiting for the next batch, from every producer. It holds the newest `capacity`. Events that never reach the host, because
/// the buffer was full or their batch could not be delivered, are counted and reported with a later batch, so the host can reject a window
/// that is missing some.
struct LabEventBuffer {
  /// Lost events: how many, and the device time (uptime ms) of the first and the last.
  struct Lost: Equatable {
    var count: Int
    var from: Double
    var to: Double

    var wire: [String: Any] { ["count": count, "from": from, "to": to] }
  }

  private let capacity: Int
  private var events: [(tm: Double, wire: [String: Any])] = []
  private var lost: Lost?
  /// What the host misses if the batch being sent never arrives. One batch is sent at a time (`LabWindow`).
  private var sending: Lost?

  init(capacity: Int) { self.capacity = capacity }

  mutating func append(_ event: [String: Any], tm: Double) {
    if events.count == capacity { lost = Self.adding(events.removeFirst().tm, to: lost) }
    events.append((tm, event))
  }

  /// Everything since the last call, for one batch. Empties the buffer.
  mutating func takeAll() -> (events: [[String: Any]], lost: Lost?) {
    defer {
      sending = events.reduce(lost) { Self.adding($1.tm, to: $0) }
      events.removeAll(keepingCapacity: true)
      lost = nil
    }
    return (events.map(\.wire), lost)
  }

  /// The batch of the last `takeAll` was given up.
  mutating func batchLost() {
    guard let batch = sending else { return }
    sending = nil
    guard let l = lost else {
      lost = batch
      return
    }
    lost = Lost(count: l.count + batch.count, from: min(l.from, batch.from), to: max(l.to, batch.to))
  }

  /// Producers run on different threads, so events are not strictly in time order.
  private static func adding(_ tm: Double, to lost: Lost?) -> Lost {
    guard let l = lost else { return Lost(count: 1, from: tm, to: tm) }
    return Lost(count: l.count + 1, from: min(l.from, tm), to: max(l.to, tm))
  }
}
