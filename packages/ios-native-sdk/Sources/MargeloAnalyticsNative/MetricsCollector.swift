import Foundation
import Darwin
#if os(iOS)
import UIKit
#endif

enum MetricsCollector {
  private static let microsecondsPerMillisecond = 1_000.0
  private static let thermalStatusUnknown = -1.0
  private static let batteryLevelUnknownPercent = -1.0

  static func collectMemory() -> [String: Double] {
    var vmInfo = task_vm_info_data_t()
    var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.stride / MemoryLayout<natural_t>.stride)

    let result = withUnsafeMutablePointer(to: &vmInfo) { ptr in
      ptr.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { intPtr in
        task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), intPtr, &count)
      }
    }

    guard result == KERN_SUCCESS else {
      return [:]
    }

    let residentSize = Double(vmInfo.resident_size)
    let physicalFootprint = Double(vmInfo.phys_footprint)
    let memoryFootprint = physicalFootprint > 0 ? physicalFootprint : residentSize
    let totalMemoryBytes = Double(ProcessInfo.processInfo.physicalMemory)
    return [
      "processMemoryFootprintBytes": memoryFootprint,
      "processResidentBytes": residentSize,
      "processResidentPeakBytes": Double(vmInfo.resident_size_peak),
      "processInternalBytes": Double(vmInfo.internal),
      "processCompressedBytes": Double(vmInfo.compressed),
      "processVirtualBytes": Double(vmInfo.virtual_size),
      "systemTotalMemoryBytes": totalMemoryBytes,
      "systemAvailableMemoryBytes": Double(max(0, Int64(totalMemoryBytes) - Int64(memoryFootprint))),
    ]
  }

  static func collectCPU() -> [String: Double] {
    var threads: thread_act_array_t?
    var threadCount: mach_msg_type_number_t = 0
    let threadsResult = task_threads(mach_task_self_, &threads, &threadCount)

    guard threadsResult == KERN_SUCCESS, let threadList = threads else {
      if let threadList = threads {
        let bytesToDeallocate = vm_size_t(Int(threadCount) * MemoryLayout<thread_t>.stride)
        let threadListAddress = vm_address_t(UInt(bitPattern: threadList))
        vm_deallocate(mach_task_self_, threadListAddress, bytesToDeallocate)
      }
      return [:]
    }

    let bytesToDeallocate = vm_size_t(Int(threadCount) * MemoryLayout<thread_t>.stride)
    let threadListAddress = vm_address_t(UInt(bitPattern: threadList))
    defer {
      vm_deallocate(mach_task_self_, threadListAddress, bytesToDeallocate)
    }

    var userTimeMicros: Double = 0
    var systemTimeMicros: Double = 0
    var cpuUsageScaled: Double = 0
    let processorCount = Double(max(1, ProcessInfo.processInfo.activeProcessorCount))

    for index in 0..<Int(threadCount) {
      var info = thread_basic_info()
      var infoCount = mach_msg_type_number_t(
        MemoryLayout<thread_basic_info_data_t>.size / MemoryLayout<natural_t>.size
      )
      let threadResult = withUnsafeMutablePointer(to: &info) { ptr in
        ptr.withMemoryRebound(to: integer_t.self, capacity: Int(infoCount)) { intPtr in
          thread_info(threadList[index], thread_flavor_t(THREAD_BASIC_INFO), intPtr, &infoCount)
        }
      }

      guard threadResult == KERN_SUCCESS else {
        continue
      }
      if (info.flags & TH_FLAGS_IDLE) != 0 {
        continue
      }

      cpuUsageScaled += Double(info.cpu_usage)
      userTimeMicros +=
        (Double(info.user_time.seconds) * 1_000_000) + Double(info.user_time.microseconds)
      systemTimeMicros +=
        (Double(info.system_time.seconds) * 1_000_000) + Double(info.system_time.microseconds)
    }
    let cpuUsagePercent =
      ((cpuUsageScaled / Double(TH_USAGE_SCALE)) / processorCount * 100.0)
      .clamped(to: 0.0...100.0)
    let cpuUserTimeMs = userTimeMicros / microsecondsPerMillisecond
    let cpuSystemTimeMs = systemTimeMicros / microsecondsPerMillisecond

    return [
      "cpuUserTimeMs": cpuUserTimeMs,
      "cpuSystemTimeMs": cpuSystemTimeMs,
      "cpuTotalTimeMs": cpuUserTimeMs + cpuSystemTimeMs,
      "cpuUsagePercent": cpuUsagePercent,
      "threadCount": Double(threadCount),
    ]
  }

  /// Monotonically non-decreasing process CPU time in ms: live threads (`TASK_THREAD_TIMES_INFO`)
  /// plus threads that already terminated (`task_basic_info` user/system time). CPU% over any
  /// interval is the delta of two readings divided by the wall delta. Returns nil on failure.
  static func collectCumulativeCPUTimeMs() -> Double? {
    var live = task_thread_times_info_data_t()
    var liveCount = mach_msg_type_number_t(
      MemoryLayout<task_thread_times_info_data_t>.size / MemoryLayout<natural_t>.size
    )
    let liveResult = withUnsafeMutablePointer(to: &live) { ptr in
      ptr.withMemoryRebound(to: integer_t.self, capacity: Int(liveCount)) { intPtr in
        task_info(mach_task_self_, task_flavor_t(TASK_THREAD_TIMES_INFO), intPtr, &liveCount)
      }
    }
    var basic = task_basic_info_data_t()
    var basicCount = mach_msg_type_number_t(
      MemoryLayout<task_basic_info_data_t>.size / MemoryLayout<natural_t>.size
    )
    let basicResult = withUnsafeMutablePointer(to: &basic) { ptr in
      ptr.withMemoryRebound(to: integer_t.self, capacity: Int(basicCount)) { intPtr in
        task_info(mach_task_self_, task_flavor_t(TASK_BASIC_INFO), intPtr, &basicCount)
      }
    }
    guard liveResult == KERN_SUCCESS, basicResult == KERN_SUCCESS else { return nil }
    func micros(_ t: time_value_t) -> Double { Double(t.seconds) * 1_000_000 + Double(t.microseconds) }
    let totalMicros = micros(live.user_time) + micros(live.system_time)
      + micros(basic.user_time) + micros(basic.system_time)
    return totalMicros / microsecondsPerMillisecond
  }

  /// `phys_footprint` in bytes (the number Xcode/Instruments report), or nil on failure.
  static func collectPhysFootprintBytes() -> Double? {
    var vmInfo = task_vm_info_data_t()
    var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.stride / MemoryLayout<natural_t>.stride)
    let result = withUnsafeMutablePointer(to: &vmInfo) { ptr in
      ptr.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { intPtr in
        task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), intPtr, &count)
      }
    }
    guard result == KERN_SUCCESS else { return nil }
    return Double(vmInfo.phys_footprint)
  }

  static func collectThermal() -> [String: Double] {
    let thermalLevelCount: Double

    switch ProcessInfo.processInfo.thermalState {
    case .nominal:
      thermalLevelCount = 0.0
    case .fair:
      thermalLevelCount = 1.0
    case .serious:
      thermalLevelCount = 2.0
    case .critical:
      thermalLevelCount = 3.0
    @unknown default:
      thermalLevelCount = thermalStatusUnknown
    }

    return [
      "thermalStatusLevelCount": thermalLevelCount,
      "thermalStatusAvailableFlag": thermalLevelCount == thermalStatusUnknown ? 0.0 : 1.0,
      "thermalThrottlingFlag": thermalLevelCount >= 2.0 ? 1.0 : 0.0,
    ]
  }

  static func collectBattery() -> [String: Double] {
    #if os(iOS)
    let batteryLevel = UIDevice.current.batteryLevel
    if batteryLevel < 0 {
      return [
        "batteryLevelPercent": batteryLevelUnknownPercent,
        "batteryLevelAvailableFlag": 0.0,
      ]
    }

    return [
      "batteryLevelPercent": (Double(batteryLevel) * 100.0).clamped(to: 0.0...100.0),
      "batteryLevelAvailableFlag": 1.0,
    ]
    #else
    return [
      "batteryLevelPercent": batteryLevelUnknownPercent,
      "batteryLevelAvailableFlag": 0.0,
    ]
    #endif
  }
}

private extension Double {
  func clamped(to limits: ClosedRange<Double>) -> Double {
    min(max(self, limits.lowerBound), limits.upperBound)
  }
}
