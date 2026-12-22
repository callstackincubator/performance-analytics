import Foundation

public struct MetricValue {
  public let value: Double
  public let unit: String

  public init(_ value: Double, unit: String) {
    self.value = value
    self.unit = unit
  }
}

public enum MetricOutcome: String {
  case success, failure
}

@objcMembers
public final class MargeloAnalyticsPerformanceEntry: NSObject {
  public let name: String
  public let entryType: String
  public let startTimeMs: Double
  public let durationMs: Double
  public let metrics: [String: NSNumber]
  public let dimensions: [String: String]

  public init(
    name: String,
    entryType: String,
    startTimeMs: Double,
    durationMs: Double,
    metrics: [String: NSNumber] = [:],
    dimensions: [String: String] = [:]
  ) {
    self.name = name
    self.entryType = entryType
    self.startTimeMs = startTimeMs
    self.durationMs = durationMs
    self.metrics = metrics
    self.dimensions = dimensions
  }

  /// The lab wire format has a single string map. A metric and a dimension can share a key.
  @nonobjc func labMetricDetail() -> [String: String] {
    var detail = [String: String](minimumCapacity: metrics.count + dimensions.count)
    for (key, value) in metrics { detail["metric.\(key)"] = value.stringValue }
    for (key, label) in dimensions { detail["dimension.\(key)"] = label }
    return detail
  }

  func sampleTimestamp(drainedAt: Int64) -> Int64? {
    guard entryType == "metric" else { return drainedAt }
    let timestampMs = startTimeMs.rounded(.towardZero)
    return Int64(exactly: timestampMs)
  }
}

final class ManualPerformanceEntries {
  static let shared = ManualPerformanceEntries()

  private let lock = NSLock()
  private var marks: [String: Double] = [:]
  private var entries: [MargeloAnalyticsPerformanceEntry] = []

  private init() {}

  private var enabled = false

  func setEnabled(_ value: Bool) {
    lock.lock()
    defer { lock.unlock() }
    enabled = value
    if !value {
      marks.removeAll()
      entries.removeAll()
    }
  }

  func mark(name: String, atMs: Double = Date().timeIntervalSince1970 * 1000) {
    lock.lock()
    if enabled { marks[name] = atMs }
    lock.unlock()
  }

  func measure(name: String, startMark: String, endMark: String?) -> Bool {
    lock.lock()
    defer { lock.unlock() }

    guard let start = marks[startMark] else {
      return false
    }

    let end: Double
    if let endMark, !endMark.isEmpty {
      guard let markedEnd = marks[endMark] else {
        return false
      }
      end = markedEnd
    } else {
      end = Date().timeIntervalSince1970 * 1000
    }

    entries.append(
      MargeloAnalyticsPerformanceEntry(
        name: name,
        entryType: "measure",
        startTimeMs: start,
        durationMs: max(0, end - start)
      )
    )

    return true
  }

  @discardableResult
  func record(entry: MargeloAnalyticsPerformanceEntry) -> Bool {
    lock.lock()
    defer { lock.unlock() }
    guard enabled else { return false }
    entries.append(entry)
    return true
  }

  func drainEntries() -> [MargeloAnalyticsPerformanceEntry] {
    lock.lock()
    defer { lock.unlock() }

    if entries.isEmpty {
      return []
    }

    let snapshot = entries
    entries.removeAll()
    return snapshot
  }
}
