import Darwin
import Foundation
import QuartzCore
import UIKit

enum StartupTiming {
  static let isPrewarmed = ProcessInfo.processInfo.environment["ActivePrewarm"] == "1"

  static let processStartUptimeMs: Double? = {
    var process = kinfo_proc()
    var size = MemoryLayout<kinfo_proc>.size
    let processId = getpid()
    var mib: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, processId]
    let status = mib.withUnsafeMutableBufferPointer { buffer in
      let count = u_int(buffer.count)
      return sysctl(buffer.baseAddress, count, &process, &size, nil, 0)
    }
    guard status == 0 else {
      AnalyticsLogger.w("Unable to read process start time; startup timing is unavailable.")
      return nil
    }
    let startTime = process.kp_proc.p_starttime
    let seconds = Double(startTime.tv_sec)
    let microseconds = Double(startTime.tv_usec)
    let processStartWallSeconds = seconds + microseconds / 1_000_000
    let now = Date()
    let wallSeconds = now.timeIntervalSince1970
    let uptimeSeconds = CACurrentMediaTime()
    let elapsedSeconds = wallSeconds - processStartWallSeconds
    return (uptimeSeconds - elapsedSeconds) * 1_000
  }()

  private static let lock = NSLock()
  private static var firstActivationMs: Double?
  private static let activationObserver = NotificationCenter.default.addObserver(
    forName: UIApplication.didBecomeActiveNotification, object: nil, queue: nil
  ) { _ in recordActivation() }

  static func recordActivation() {
    guard isPrewarmed else { return }
    let uptimeMs = CACurrentMediaTime() * 1_000
    lock.lock()
    defer { lock.unlock() }
    if firstActivationMs == nil { firstActivationMs = uptimeMs }
  }

  static var launch: AppStartInfo? {
    if isPrewarmed {
      lock.lock()
      defer { lock.unlock() }
      guard let firstActivationMs else { return nil }
      return AppStartInfo(startUptimeMs: firstActivationMs, startType: .warm)
    }
    guard let processStartUptimeMs else { return nil }
    return AppStartInfo(startUptimeMs: processStartUptimeMs, startType: .cold)
  }

  // Keep the relative timeline intact without uploading time since device boot.
  static func makeProcessRelative(_ metrics: inout [String: Double], origin: Double?) {
    let hasRuntimeStart = metrics["performanceStartTimeMs"] != nil
    for key in metrics.keys where uptimeKeys.contains(key) {
      guard let time = metrics[key], let origin else {
        metrics.removeValue(forKey: key)
        continue
      }
      // React Native rounds marks to nanoseconds, including the process start mark itself.
      let elapsedMs = time - origin
      let oneNanosecondMs = 0.000001
      if abs(elapsedMs) < oneNanosecondMs {
        metrics[key] = 0
      } else if elapsedMs > 0 {
        metrics[key] = elapsedMs
      } else {
        metrics.removeValue(forKey: key)
      }
    }
    // A React Native measure with no explicit start uses zero and can put uptime in its duration.
    if hasRuntimeStart && metrics["performanceStartTimeMs"] == nil {
      metrics.removeValue(forKey: "performanceDurationMs")
    }
  }

  private static let uptimeKeys: Set<String> = [
    "appStartTimeStartUptimeMs", "appStartTimeEndUptimeMs",
    "reactNativeStartupStartTimeMs", "reactNativeStartupEndTimeMs",
    "reactNativeStartupInitializeRuntimeStartTimeMs",
    "reactNativeStartupExecuteJavaScriptBundleEntryPointStartTimeMs",
    "performanceStartTimeMs", "performanceProcessingStartTimeMs", "performanceProcessingEndTimeMs",
    "performanceTaskEndTimeMs", "performanceFetchStartTimeMs", "performanceRequestStartTimeMs",
    "performanceConnectStartTimeMs", "performanceConnectEndTimeMs",
    "performanceResponseStartTimeMs", "performanceResponseEndTimeMs",
  ]

  static func capture() {
    if isPrewarmed { _ = activationObserver }
    _ = processStartUptimeMs
  }
}
