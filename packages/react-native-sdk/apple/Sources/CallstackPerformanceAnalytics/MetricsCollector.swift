import Foundation
import Darwin
#if os(iOS)
import UIKit
#endif

enum MetricsCollector {
  private static let microsecondsPerMillisecond = 1_000.0
  private static let thermalStatusUnknown = -1.0
  private static let batteryLevelUnknownPercent = -1.0

  /// The process's `TASK_VM_INFO`, or nil when `task_info` fails.
  private static func taskVMInfo() -> task_vm_info_data_t? {
    var vmInfo = task_vm_info_data_t()
    var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.stride / MemoryLayout<natural_t>.stride)
    let result = withUnsafeMutablePointer(to: &vmInfo) { ptr in
      ptr.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { intPtr in
        task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), intPtr, &count)
      }
    }
    return result == KERN_SUCCESS ? vmInfo : nil
  }

  /// `phys_footprint` (the number Xcode/Instruments report), or `resident_size` where the kernel reports none.
  static func footprintBytes(_ info: task_vm_info_data_t) -> Double {
    Double(info.phys_footprint > 0 ? UInt64(info.phys_footprint) : UInt64(info.resident_size))
  }

  static func collectMemory() -> [String: Double] {
    guard let vmInfo = taskVMInfo() else {
      return [:]
    }

    let residentSize = Double(vmInfo.resident_size)
    let memoryFootprint = footprintBytes(vmInfo)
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

  /// One process-wide snapshot includes exited threads without counting a worker twice as it exits.
  static func collectCumulativeCPUTimeMs() -> Double? {
    var usage = rusage()
    guard getrusage(RUSAGE_SELF, &usage) == 0 else { return nil }
    let seconds = usage.ru_utime.tv_sec + usage.ru_stime.tv_sec
    let micros = usage.ru_utime.tv_usec + usage.ru_stime.tv_usec
    return Double(seconds) * 1_000 + Double(micros) / microsecondsPerMillisecond
  }

  /// The process's memory footprint in bytes, or nil on failure.
  static func collectFootprintBytes() -> Double? {
    taskVMInfo().map(footprintBytes)
  }

  /// `ProcessInfo.ThermalState` as a level: 0 nominal, 1 fair, 2 serious, 3 critical, -1 for a state this SDK does not know.
  static func thermalLevel(_ state: ProcessInfo.ThermalState) -> Int {
    switch state {
    case .nominal: return 0
    case .fair: return 1
    case .serious: return 2
    case .critical: return 3
    @unknown default: return Int(thermalStatusUnknown)
    }
  }

  static func collectThermal() -> [String: Double] {
    let thermalLevelCount = Double(thermalLevel(ProcessInfo.processInfo.thermalState))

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
