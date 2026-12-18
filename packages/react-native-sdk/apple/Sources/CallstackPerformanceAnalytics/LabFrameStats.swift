import Foundation

/// Frames committed since the last lab tick, summed. `FrameCollector` feeds it one frame at a time; `LabSink` drains it on every
/// sample tick into an `app.frames` event, so the host can window the counts by an iteration's t0..t1 without a per-frame event
/// (120 per second on ProMotion) crossing the wire.
struct LabFrameStats: Equatable {
  private(set) var frames = 0
  /// Frames that completed after their deadline.
  private(set) var late = 0
  /// Estimated presentation time lost to missed slots (`PresentationHitchEstimator`), ms.
  private(set) var hitchMs = 0.0
  /// Sum of how far late frames overran their deadline, ms.
  private(set) var overrunMs = 0.0
  private(set) var worstOverrunMs = 0.0

  var isEmpty: Bool { frames == 0 }

  /// `overrun` and `hitch` are seconds, like the frame callbacks provide them.
  mutating func record(overrun: Double, hitch: Double) {
    frames += 1
    if overrun > 0 {
      late += 1
      overrunMs += overrun * 1000
      worstOverrunMs = max(worstOverrunMs, overrun * 1000)
    }
    if hitch > 0 { hitchMs += hitch * 1000 }
  }

  /// The `detail` of an `app.frames` event (strings, as every lab event detail is). Resets the counters. nil when no frame was committed.
  mutating func takeDetail() -> [String: String]? {
    guard !isEmpty else { return nil }
    let detail = [
      "frames": String(frames),
      "late": String(late),
      "hitchMs": String(format: "%.3f", hitchMs),
      "overrunMs": String(format: "%.3f", overrunMs),
      "worstOverrunMs": String(format: "%.3f", worstOverrunMs),
    ]
    self = LabFrameStats()
    return detail
  }
}
