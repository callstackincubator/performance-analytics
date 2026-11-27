final class FrameScope {
  let screen: String
  let phase: String
  let from: String
  let transition: String
  private(set) var total = 0
  private var late = 0
  private var totalTime = 0.0
  private var lateTime = 0.0
  private var overrunTime = 0.0
  private var hitchCount = 0
  private var hitchTime = 0.0

  init(screen: String, phase: String, from: String, transition: String) {
    self.screen = screen
    self.phase = phase
    self.from = from
    self.transition = transition
  }

  func record(duration: Double, overrun: Double, hitch: Double) {
    total += 1
    totalTime += duration
    if overrun > 0 {
      late += 1
      lateTime += duration
      overrunTime += overrun
    }
    if hitch > 0 {
      hitchCount += 1
      hitchTime += hitch
    }
  }

  func takeSample() -> ([String: Double], [String: String]) {
    let metrics = [
      "totalFrameCount": Double(total), "jankFrameCount": Double(late),
      "totalFrameTimeMs": totalTime * 1000, "jankFrameTimeMs": lateTime * 1000,
      "frameDeadlineOverrunMs": overrunTime * 1000,
      "estimatedHitchCount": Double(hitchCount), "estimatedHitchTimeMs": hitchTime * 1000,
    ]
    var dimensions = ["phase": phase, "frameTimingSource": "iosCommitDeadline"]
    if !screen.isEmpty { dimensions["screen"] = screen }
    if !from.isEmpty { dimensions["fromScreen"] = from }
    if !transition.isEmpty { dimensions["transitionId"] = transition }
    total = 0
    late = 0
    totalTime = 0
    lateTime = 0
    overrunTime = 0
    hitchCount = 0
    hitchTime = 0
    return (metrics, dimensions)
  }
}
