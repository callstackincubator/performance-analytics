import Foundation
#if os(iOS)
import UIKit
#endif

enum DeviceInfo {
  static func collect() -> [String: Any] {
    let processInfo = ProcessInfo.processInfo
    let physicalMemory = Int64(processInfo.physicalMemory)
    let cpuCores = processInfo.activeProcessorCount

    let appVersion =
      Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
      ?? Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String
      ?? "unknown"

    #if os(iOS)
    let screenBounds = UIScreen.main.bounds
    let screenScale = UIScreen.main.scale
    let deviceId = UIDevice.current.identifierForVendor?.uuidString ?? "unknown"
    let deviceModel = UIDevice.current.model
    let osName = "ios"
    let osVersion = UIDevice.current.systemVersion
    let screenWidth = Int(screenBounds.width * screenScale)
    let screenHeight = Int(screenBounds.height * screenScale)
    #else
    let screenScale = 1.0
    let deviceId = "unknown"
    let deviceModel = processInfo.hostName
    let osName = "darwin"
    let osVersion = processInfo.operatingSystemVersionString
    let screenWidth = 0
    let screenHeight = 0
    #endif

    let deviceInfo: [String: Any] = [
      "deviceId": deviceId,
      "deviceModel": deviceModel,
      "osName": osName,
      "osVersion": osVersion,
      "appVersion": appVersion,
      "cpuCores": cpuCores,
      "totalMemory": physicalMemory,
      "screenWidth": screenWidth,
      "screenHeight": screenHeight,
      "screenScale": Double(screenScale),
      "locale": Locale.current.identifier,
      "memoryClass": deriveMemoryClass(totalMemoryBytes: physicalMemory),
      "performanceClass": derivePerformanceClass(cpuCores: cpuCores, totalMemoryBytes: physicalMemory),
    ]

    return deviceInfo
  }

  private static func deriveMemoryClass(totalMemoryBytes: Int64) -> String {
    let gb = totalMemoryBytes / (1024 * 1024 * 1024)
    switch gb {
    case ...2:
      return "low"
    case ...4:
      return "mid"
    default:
      return "high"
    }
  }

  private static func derivePerformanceClass(cpuCores: Int, totalMemoryBytes: Int64) -> String {
    let gb = totalMemoryBytes / (1024 * 1024 * 1024)
    if cpuCores <= 4 || gb <= 2 {
      return "low"
    }
    if cpuCores <= 6 || gb <= 4 {
      return "mid"
    }
    return "high"
  }
}
