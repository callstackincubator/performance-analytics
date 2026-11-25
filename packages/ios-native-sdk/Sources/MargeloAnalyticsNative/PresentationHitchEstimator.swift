import Foundation

/// Estimates missed presentation slots from app commits. UIKit does not expose GPU or compositor misses here.
final class PresentationHitchEstimator {
  private let minimumInterval: Double
  private var interval: Double
  private var previousStart: Double?
  private var previousWasLate = false
  private var previousPresentation: Double?

  init(maximumRefreshRate: Int) {
    minimumInterval = 1 / Double(maximumRefreshRate)
    interval = minimumInterval
  }

  func hitchTime(start: Double, presentation: Double, deadline: Double, completion: Double) -> Double {
    if let previousStart, !previousWasLate {
      let gap = start - previousStart
      // Sparse updates can be separated by idle time. Only consecutive refresh-sized gaps inform cadence.
      if gap >= minimumInterval * 0.95 && gap <= 1.0 / 24.0 {
        interval = gap
      }
    }
    previousStart = start
    let overrun = completion - deadline
    previousWasLate = overrun > 0
    guard overrun > 0 else {
      previousPresentation = presentation
      return 0
    }
    let missedSlots = ceil(overrun / interval)
    let estimatedPresentation = presentation + missedSlots * interval
    let earliest = previousPresentation.map { $0 + interval } ?? presentation
    let hitchStart = max(presentation, earliest)
    previousPresentation = estimatedPresentation
    return max(0, estimatedPresentation - hitchStart)
  }
}
