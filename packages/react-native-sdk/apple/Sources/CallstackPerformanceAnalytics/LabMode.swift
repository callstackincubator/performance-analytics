import Foundation

/// Metrics the lab sampler can stream.
enum LabMetric: String, CaseIterable {
  case cpu
  case memory
}

/// Resolved lab-mode configuration. Exists only when the build opted in AND a lab host was supplied.
struct LabModeConfig: Equatable {
  /// Lab host origin (scheme + host + port). Never carries a path or query.
  var host: URL
  var sampleIntervalMs: Double
  var metrics: Set<LabMetric>
  /// Flush cadence when no measurement window API is in use.
  var flushIntervalMs: Double
  /// Disable the idle timer for the lab session (`-CALLSTACK_REGRESSION_LAB_SCREEN_AWAKE 1`). Off unless asked: the app's own setting is left alone.
  var screenAwake: Bool = false

  func sample(seq: Int, now: Double, cpu: () -> Double?, memory: () -> Double?) -> [String: Any] {
    var sample: [String: Any] = ["seq": seq, "tm": now]
    if metrics.contains(.cpu) { sample["cpuMs"] = cpu() }
    if metrics.contains(.memory) { sample["memBytes"] = memory() }
    return sample
  }
}

/// JS-side overrides (`AnalyticsConfig.lab`). Only honored when lab mode is enabled.
struct LabOverrides: Equatable {
  var sampleIntervalMs: Double?
  var metrics: [String]?
}

/// Local-only "lab mode" gate.
///
/// Lab mode is enabled only if BOTH hold:
///  1. the binary was built with the `CALLSTACK_REGRESSION_LAB` Swift compilation condition (`compiledIn`), and
///  2. a lab host was supplied out-of-band: launch argument `-CALLSTACK_REGRESSION_LAB_HOST <url>`, env `CALLSTACK_REGRESSION_LAB_HOST`,
///     or Info.plist key `CallstackRegressionLabHost`.
/// Anything else leaves the SDK exactly as in a normal build (10 s default, 1 s floor, no lab sink).
enum LabMode {
  static let hostKey = "CALLSTACK_REGRESSION_LAB_HOST"
  static let plistHostKey = "CallstackRegressionLabHost"
  static let intervalKey = "CALLSTACK_REGRESSION_LAB_INTERVAL_MS"
  static let metricsKey = "CALLSTACK_REGRESSION_LAB_METRICS"
  static let screenAwakeKey = "CALLSTACK_REGRESSION_LAB_SCREEN_AWAKE"

  static let defaultLabIntervalMs = 100.0
  static let labIntervalFloorMs = 100.0
  static let normalIntervalFloorMs = 1_000.0
  static let defaultFlushIntervalMs = 250.0
  static let maxHoldMs = 60_000.0

  /// Compile-time switch. Set by the `CALLSTACK_REGRESSION_LAB` Swift active compilation condition.
  static let compiledIn: Bool = {
    #if CALLSTACK_REGRESSION_LAB
    return true
    #else
    return false
    #endif
  }()

  static let enabled = compiledIn && resolve(warn: { _ in }) != nil

  /// Pure resolver (all inputs injected so both gates are unit-testable).
  /// Returns nil when lab mode must stay off.
  static func resolve(
    compiledIn: Bool = LabMode.compiledIn,
    arguments: [String] = ProcessInfo.processInfo.arguments,
    environment: [String: String] = ProcessInfo.processInfo.environment,
    infoPlist: [String: Any] = Bundle.main.infoDictionary ?? [:],
    overrides: LabOverrides? = nil,
    warn: (String) -> Void = { AnalyticsLogger.w($0) }
  ) -> LabModeConfig? {
    guard compiledIn else {
      if overrides != nil || hostString(arguments: arguments, environment: environment, infoPlist: [:]) != nil {
        warn("Lab mode requested but this build lacks the CALLSTACK_REGRESSION_LAB flag; ignoring.")
      }
      return nil
    }
    guard let raw = hostString(arguments: arguments, environment: environment, infoPlist: infoPlist),
          let host = originOnly(raw)
    else {
      warn("CALLSTACK_REGRESSION_LAB build but no valid lab host (-\(hostKey), env \(hostKey) or Info.plist \(plistHostKey)); lab mode off.")
      return nil
    }

    // launch argument first (the only channel callstack regression has on a physical iPhone), then env
    var interval = Double(argumentValue(intervalKey, in: arguments) ?? environment[intervalKey] ?? "") ?? defaultLabIntervalMs
    if let requested = overrides?.sampleIntervalMs { interval = requested }
    interval = clampLabInterval(interval)

    let selection = argumentValue(metricsKey, in: arguments) ?? environment[metricsKey]
    let names = overrides?.metrics ?? selection?.components(separatedBy: ",")
    let metrics = names.map { values in
      Set(values.compactMap { LabMetric(rawValue: $0.trimmingCharacters(in: .whitespaces)) })
    } ?? Set(LabMetric.allCases)
    let awake = argumentValue(screenAwakeKey, in: arguments) ?? environment[screenAwakeKey]
    return LabModeConfig(host: host, sampleIntervalMs: interval, metrics: metrics, flushIntervalMs: defaultFlushIntervalMs, screenAwake: awake == "1" || awake == "true")
  }

  static func clampNormalInterval(_ requestedMs: Double) -> Double {
    max(normalIntervalFloorMs, requestedMs)
  }

  static func clampLabInterval(_ ms: Double) -> Double {
    guard ms.isFinite else { return defaultLabIntervalMs }
    return max(labIntervalFloorMs, ms)
  }

  private static func argumentValue(_ key: String, in arguments: [String]) -> String? {
    guard let i = arguments.firstIndex(of: "-\(key)"), arguments.indices.contains(i + 1) else { return nil }
    return arguments[i + 1]
  }

  private static func hostString(arguments: [String], environment: [String: String], infoPlist: [String: Any]) -> String? {
    if let v = argumentValue(hostKey, in: arguments) { return v }
    if let v = environment[hostKey], !v.isEmpty { return v }
    if let v = infoPlist[plistHostKey] as? String, !v.isEmpty { return v }
    return nil
  }

  /// Keep only scheme://host[:port]; reject anything that is not http(s).
  static func originOnly(_ raw: String) -> URL? {
    guard var c = URLComponents(string: raw.trimmingCharacters(in: .whitespacesAndNewlines)),
          let scheme = c.scheme?.lowercased(), scheme == "http" || scheme == "https",
          let h = c.host, !h.isEmpty
    else { return nil }
    c.user = nil; c.password = nil; c.path = ""; c.query = nil; c.fragment = nil
    return c.url
  }
}
