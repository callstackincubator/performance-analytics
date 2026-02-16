import Foundation
import Darwin

enum MetricsCollector {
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
    return [
      "physFootprint": Double(vmInfo.phys_footprint),
      "residentSize": residentSize,
      "residentSizePeak": Double(vmInfo.resident_size_peak),
      "internal": Double(vmInfo.internal),
      "compressed": Double(vmInfo.compressed),
      "virtualSize": Double(vmInfo.virtual_size),
      "availableMemory": Double(max(0, Int64(ProcessInfo.processInfo.physicalMemory) - Int64(residentSize))),
    ]
  }

  static func collectCPU() -> [String: Double] {
    var threads: thread_act_array_t?
    var threadCount: mach_msg_type_number_t = 0
    let threadsResult = task_threads(mach_task_self_, &threads, &threadCount)

    guard threadsResult == KERN_SUCCESS, let threadList = threads else {
      return [:]
    }

    var userTimeMicros: Double = 0
    var systemTimeMicros: Double = 0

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

      userTimeMicros +=
        (Double(info.user_time.seconds) * 1_000_000) + Double(info.user_time.microseconds)
      systemTimeMicros +=
        (Double(info.system_time.seconds) * 1_000_000) + Double(info.system_time.microseconds)
    }

    let bytesToDeallocate = vm_size_t(Int(threadCount) * MemoryLayout<thread_t>.stride)
    let threadListAddress = vm_address_t(UInt(bitPattern: threadList))
    vm_deallocate(mach_task_self_, threadListAddress, bytesToDeallocate)

    return [
      "cpuUserTime": userTimeMicros,
      "cpuSystemTime": systemTimeMicros,
      "threadCount": Double(threadCount),
    ]
  }
}
