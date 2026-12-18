import Foundation
import Network
import os
#if os(iOS)
import UIKit
#endif

/// Device-environment snapshot of lab mode (ticket 3.6). Collected only on request (`snapshot` control command) and never
/// inside a measurement window; the wire form rides the sample batches as `states`.
struct LabDeviceState: Equatable {
  /// `ProcessInfo.ThermalState` raw value: 0 nominal, 1 fair, 2 serious, 3 critical.
  var thermal: Int
  var lowPower: Bool
  /// 0...1, nil when the OS reports none (simulator, monitoring off).
  var batteryLevel: Double?
  var batteryState: String
  var brightness: Double?
  var availableMemoryBytes: Double?
  var physicalMemoryBytes: Double
  var maxFps: Int?
  var network: String
  var reduceMotion: Bool?
  var idleTimerDisabled: Bool?

  static let thermalNames = ["nominal", "fair", "serious", "critical"]

  static func thermalName(_ raw: Int) -> String {
    thermalNames.indices.contains(raw) ? thermalNames[raw] : "unknown"
  }

  static func thermalRaw(_ s: ProcessInfo.ThermalState) -> Int {
    switch s {
    case .nominal: return 0
    case .fair: return 1
    case .serious: return 2
    case .critical: return 3
    @unknown default: return -1
    }
  }

  /// Wire object. Unknown readings are left out, never sent as sentinels.
  func wire(tm: Double, id: Int, tag: String) -> [String: Any] {
    var o: [String: Any] = [
      "tm": tm, "id": id, "tag": tag,
      "thermal": thermal, "lowPower": lowPower, "batteryState": batteryState,
      "physMemBytes": physicalMemoryBytes, "network": network,
    ]
    if let batteryLevel { o["batteryLevel"] = batteryLevel }
    if let brightness { o["brightness"] = brightness }
    if let availableMemoryBytes { o["availMemBytes"] = availableMemoryBytes }
    if let maxFps { o["maxFps"] = maxFps }
    if let reduceMotion { o["reduceMotion"] = reduceMotion }
    if let idleTimerDisabled { o["idleTimerDisabled"] = idleTimerDisabled }
    return o
  }

  /// Reads the device. UIKit properties are main-thread state: call from the main thread (`LabSink` hops there).
  static func collect(network: String) -> LabDeviceState {
    let info = ProcessInfo.processInfo
    var battery: Double?
    var batteryState = "unknown"
    var brightness: Double?
    var maxFps: Int?
    var reduceMotion: Bool?
    var idle: Bool?
    #if os(iOS)
    // monitoring stays off between snapshots: it keeps the battery gauge polling
    let device = UIDevice.current
    let was = device.isBatteryMonitoringEnabled
    device.isBatteryMonitoringEnabled = true
    if device.batteryLevel >= 0 { battery = Double(device.batteryLevel) }
    switch device.batteryState {
    case .unplugged: batteryState = "unplugged"
    case .charging: batteryState = "charging"
    case .full: batteryState = "full"
    default: batteryState = "unknown"
    }
    device.isBatteryMonitoringEnabled = was
    brightness = Double(UIScreen.main.brightness)
    maxFps = UIScreen.main.maximumFramesPerSecond
    reduceMotion = UIAccessibility.isReduceMotionEnabled
    idle = UIApplication.shared.isIdleTimerDisabled
    #endif
    let avail = Double(os_proc_available_memory())
    return LabDeviceState(
      thermal: thermalRaw(info.thermalState),
      lowPower: info.isLowPowerModeEnabled,
      batteryLevel: battery,
      batteryState: batteryState,
      brightness: brightness,
      availableMemoryBytes: avail > 0 ? avail : nil,
      physicalMemoryBytes: Double(info.physicalMemory),
      maxFps: maxFps,
      network: network,
      reduceMotion: reduceMotion,
      idleTimerDisabled: idle
    )
  }
}

/// Latest network path, kept by an `NWPathMonitor` that runs for the lab session (it only wakes on a path change).
final class LabNetworkPath {
  private let lock = NSLock()
  private var value = "unknown"
  private var monitor: NWPathMonitor?

  var current: String { lock.lock(); defer { lock.unlock() }; return value }

  func start() {
    guard monitor == nil else { return }
    let m = NWPathMonitor()
    m.pathUpdateHandler = { [weak self] path in
      guard let self else { return }
      self.lock.lock(); self.value = LabNetworkPath.describe(path); self.lock.unlock()
    }
    m.start(queue: DispatchQueue(label: "com.margeloanalyticssdk.lab.path", qos: .utility))
    monitor = m
  }

  static func describe(_ path: NWPath) -> String {
    guard path.status == .satisfied else { return "none" }
    if path.usesInterfaceType(.wifi) { return "wifi" }
    if path.usesInterfaceType(.cellular) { return "cellular" }
    if path.usesInterfaceType(.wiredEthernet) { return "wired" }
    return "other"
  }
}
