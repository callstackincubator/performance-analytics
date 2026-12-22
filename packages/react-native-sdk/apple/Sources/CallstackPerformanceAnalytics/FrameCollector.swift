import Foundation
import QuartzCore
import UIKit

@available(iOS 18.0, *)
final class FrameCollector {
  static let shared = FrameCollector()

  private let lock = NSLock()
  private var current = FrameScope(screen: "", phase: "unknown", from: "", transition: "")
  private var pending: [FrameScope] = []
  private var outcomes: [(String, String, Int64)] = []
  private var enabled = false
  private var generation = 0
  private var labEnabled = false
  private var labStats = LabFrameStats()
  // UIKit owns the update callbacks and scene lifecycle on the main thread.
  private var links: [ObjectIdentifier: UIUpdateLink] = [:]
  private var observers: [NSObjectProtocol] = []

  func disable() {
    lock.lock()
    enabled = false
    generation += 1
    pending.removeAll()
    outcomes.removeAll()
    current = FrameScope(screen: "", phase: "unknown", from: "", transition: "")
    lock.unlock()
    DispatchQueue.main.async {
      for link in self.links.values { link.isEnabled = false }
      self.links.removeAll()
      let center = NotificationCenter.default
      for observer in self.observers { center.removeObserver(observer) }
      self.observers.removeAll()
    }
  }

  func enable() {
    lock.lock()
    enabled = true
    lock.unlock()
    DispatchQueue.main.async { [weak self] in
      guard let self, self.observers.isEmpty else { return }
      let center = NotificationCenter.default
      self.observers.append(center.addObserver(forName: UIScene.didActivateNotification, object: nil, queue: .main) { [weak self] note in
        if let scene = note.object as? UIWindowScene { self?.attach(scene) }
      })
      self.observers.append(center.addObserver(forName: UIScene.willDeactivateNotification, object: nil, queue: .main) { [weak self] note in
        if let scene = note.object as? UIWindowScene { self?.detach(scene) }
      })
      for case let scene as UIWindowScene in UIApplication.shared.connectedScenes where scene.activationState == .foregroundActive {
        self.attach(scene)
      }
    }
  }

  private func attach(_ scene: UIWindowScene) {
    let key = ObjectIdentifier(scene)
    guard links[key] == nil else { return }
    lock.lock()
    let linkGeneration = generation
    lock.unlock()
    let link = UIUpdateLink(windowScene: scene)
    let timing = PresentationHitchEstimator(maximumRefreshRate: scene.screen.maximumFramesPerSecond)
    var updatingScope: FrameScope?
    link.addAction(to: .afterUpdateScheduled) { [weak self] _, _ in
      updatingScope = self?.currentScope()
    }
    link.addAction(to: .afterCATransactionCommit) { [weak self] _, update in
      let completion = CACurrentMediaTime()
      let deadline = update.completionDeadlineTime
      let start = update.modelTime
      guard let scope = updatingScope, deadline > start else { return }
      let delay = timing.hitchTime(start: start, presentation: update.estimatedPresentationTime,
                                  deadline: deadline, completion: completion)
      self?.record(generation: linkGeneration, scope: scope, duration: max(0, completion - start),
                   overrun: max(0, completion - deadline), hitch: delay)
    }
    links[key] = link
    link.isEnabled = true
  }

  private func detach(_ scene: UIWindowScene) {
    let key = ObjectIdentifier(scene)
    let link = links.removeValue(forKey: key)
    link?.isEnabled = false
  }

  func mark(screen: String, phase: String, from: String, transition: String) {
    lock.lock()
    defer { lock.unlock() }
    guard enabled, !labEnabled else { return }
    if current.screen == screen, current.phase == phase,
       current.from == from, current.transition == transition { return }
    current = FrameScope(screen: screen, phase: phase, from: from, transition: transition)
  }

  func finish(transition: String, outcome: String) {
    let timestamp = Int64(Date().timeIntervalSince1970 * 1000)
    lock.lock()
    if enabled && !labEnabled { outcomes.append((transition, outcome, timestamp)) }
    lock.unlock()
  }

  private func currentScope() -> FrameScope {
    lock.lock()
    defer { lock.unlock() }
    return current
  }

  /// Lab mode only: start summing every committed frame for `drainLab()`.
  func setLab(enabled: Bool) {
    lock.lock()
    labEnabled = enabled
    labStats = LabFrameStats()
    lock.unlock()
  }

  /// Frames since the previous call as an `app.frames` event detail, or nil when none was committed (an idle screen).
  func drainLab() -> [String: String]? {
    lock.lock()
    defer { lock.unlock() }
    return labEnabled ? labStats.takeDetail() : nil
  }

  private func record(generation: Int, scope: FrameScope, duration: Double, overrun: Double, hitch: Double) {
    lock.lock()
    defer { lock.unlock() }
    guard enabled, generation == self.generation else { return }
    if labEnabled {
      labStats.record(overrun: overrun, hitch: hitch)
      return
    }
    if scope.total == 0 { pending.append(scope) }
    scope.record(duration: duration, overrun: overrun, hitch: hitch)
  }

  func drain(into store: DataStore, timestamp: Int64) {
    lock.lock()
    var samples: [([String: Double], [String: String])] = []
    for scope in pending {
      samples.append(scope.takeSample())
    }
    pending.removeAll(keepingCapacity: true)
    let finished = outcomes
    outcomes.removeAll(keepingCapacity: true)
    lock.unlock()
    for (metrics, dimensions) in samples {
      store.addSample(type: "frames", timestamp: timestamp, metrics: metrics, dimensions: dimensions)
    }
    for (transition, outcome, endTime) in finished {
      store.addSample(type: "navigationTransition", timestamp: endTime, metrics: [:],
                      dimensions: ["transitionId": transition, "outcome": outcome])
    }
  }
}
