import Darwin
import Foundation
import QuartzCore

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

  static func capture() {
    _ = isPrewarmed
    _ = processStartUptimeMs
  }
}
