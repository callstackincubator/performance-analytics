import Foundation
import UIKit

enum DeviceInfo {
  static func collect() -> [String: Any] {
    let processInfo = ProcessInfo.processInfo
    let screenBounds = UIScreen.main.bounds
    let screenScale = UIScreen.main.scale
    let physicalMemory = Int64(processInfo.physicalMemory)
    let cpuCores = processInfo.activeProcessorCount

    let appVersion =
      Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
      ?? Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String
      ?? "unknown"

    return [
      "deviceId": UIDevice.current.identifierForVendor?.uuidString ?? "unknown",
      "deviceModel": UIDevice.current.model,
      "osName": "ios",
      "osVersion": UIDevice.current.systemVersion,
      "appVersion": appVersion,
      "cpuCores": cpuCores,
      "totalMemory": physicalMemory,
      "screenWidth": Int(screenBounds.width * screenScale),
      "screenHeight": Int(screenBounds.height * screenScale),
      "screenScale": Double(screenScale),
      "locale": Locale.current.identifier,
      "memoryClass": deriveMemoryClass(totalMemoryBytes: physicalMemory),
      "performanceClass": derivePerformanceClass(cpuCores: cpuCores, totalMemoryBytes: physicalMemory),
    ]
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
