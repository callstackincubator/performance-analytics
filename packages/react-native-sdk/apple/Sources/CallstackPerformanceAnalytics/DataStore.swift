import Foundation

enum AnalyticsLogger {
  private enum LogLevel: String {
    case debug = "DEBUG"
    case info = "INFO"
    case warn = "WARN"
    case error = "ERROR"
  }

  private static let tag = "MargeloAnalyticsSdk"

  private static var isEnabled: Bool {
    #if DEBUG
    return true
    #else
    return false
    #endif
  }

  static func d(_ message: String) {
    log(.debug, message: message)
  }

  static func i(_ message: String) {
    log(.info, message: message)
  }

  static func w(_ message: String, error: Error? = nil) {
    log(.warn, message: message, error: error)
  }

  static func e(_ message: String, error: Error? = nil) {
    log(.error, message: message, error: error)
  }

  private static func log(_ level: LogLevel, message: String, error: Error? = nil) {
    guard isEnabled else {
      return
    }

    var fullMessage = message
    if let error {
      fullMessage += "\n\(error)"
    }

    writeToStderr("[\(tag)][\(level.rawValue)] \(fullMessage)")
  }

  private static func writeToStderr(_ message: String) {
    guard let data = "\(message)\n".data(using: .utf8) else {
      return
    }

    data.withUnsafeBytes { rawBuffer in
      guard let baseAddress = rawBuffer.baseAddress else {
        return
      }
      _ = fwrite(baseAddress, 1, rawBuffer.count, stderr)
    }
  }
}

final class DataStore {
  private let lock = NSLock()
  private var inMemorySamples: [[String: Any]] = []

  private var chunkId = UUID().uuidString
  private let collectionStartFile: URL
  private let currentDirectory: URL
  private let pendingDirectory: URL

  init(directory: URL = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]) {
    let root = directory.appendingPathComponent("margelo-analytics", isDirectory: true)
    collectionStartFile = root.appendingPathComponent("collection-start-ms")
    currentDirectory = root.appendingPathComponent("current", isDirectory: true)
    pendingDirectory = root.appendingPathComponent("pending", isDirectory: true)
    do {
      try FileManager.default.createDirectory(at: currentDirectory, withIntermediateDirectories: true)
      try FileManager.default.createDirectory(at: pendingDirectory, withIntermediateDirectories: true)
    } catch {
      AnalyticsLogger.w("Failed to create analytics directories", error: error)
    }
  }

  // MetricKit reports can span launches. Only accept periods entirely inside the current opt-in.
  func collectionStartMs(now: Double) -> Double {
    if let saved = try? String(contentsOf: collectionStartFile, encoding: .utf8),
       let start = Double(saved), start > 0, start <= now {
      return start
    }
    do {
      let value = String(now)
      try value.write(to: collectionStartFile, atomically: true, encoding: .utf8)
    } catch {
      AnalyticsLogger.w("Failed to persist the start of MetricKit collection.", error: error)
    }
    return now
  }

  func discard() {
    lock.lock()
    defer { lock.unlock() }
    if FileManager.default.fileExists(atPath: collectionStartFile.path) {
      deletePayload(at: collectionStartFile)
    }
    inMemorySamples.removeAll()
    chunkId = UUID().uuidString
    for directory in [currentDirectory, pendingDirectory] {
      do {
        let files = try FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)
        for file in files { deletePayload(at: file) }
      } catch {
        AnalyticsLogger.e("Failed to enumerate queued analytics files.", error: error)
      }
    }
  }

  func addSample(
    type: String,
    timestamp: Int64,
    metrics: [String: Double],
    dimensions: [String: String] = [:],
    attributes: [String: Any] = [:]
  ) {
    lock.lock()
    var sample: [String: Any] = [
      "type": type,
      "timestamp": timestamp,
      "metrics": metrics,
    ]
    if !dimensions.isEmpty {
      sample["dimensions"] = dimensions
    }
    if !attributes.isEmpty {
      sample["attributes"] = attributes
    }
    inMemorySamples.append(sample)
    lock.unlock()
  }

  private var activeFileName: String { "chunk-\(chunkId).json" }

  func promoteStaleCurrentSessions() -> Int {
    lock.lock()
    defer { lock.unlock() }
    var moved = 0
    for file in jsonPayloadFiles(in: currentDirectory) where file.lastPathComponent != activeFileName {
      let pending = pendingDirectory.appendingPathComponent(file.lastPathComponent)
      do {
        try FileManager.default.moveItem(at: file, to: pending)
        moved += 1
      } catch {
        AnalyticsLogger.w("Failed to promote stale checkpoint", error: error)
      }
    }
    return moved
  }

  // Checkpoints replace the active file until a single atomic rename hands it to the uploader.
  func flushCurrentSessionToDisk(
    sessionId: String,
    device: [String: Any],
    sessionMetadata: [String: Any] = [:],
    seal: Bool = false
  ) {
    lock.lock()
    defer { lock.unlock() }
    guard !inMemorySamples.isEmpty else { return }
    let file = currentDirectory.appendingPathComponent(activeFileName)
    let payload: [String: Any] = [
      "sessionId": sessionId,
      "chunkId": chunkId,
      "device": device,
      "sessionMetadata": sessionMetadata,
      "samples": inMemorySamples,
    ]
    do {
      let data = try JSONSerialization.data(withJSONObject: payload)
      try data.write(to: file, options: .atomic)
      guard seal else { return }

      let pending = pendingDirectory.appendingPathComponent(activeFileName)
      try FileManager.default.moveItem(at: file, to: pending)
      inMemorySamples.removeAll()
      chunkId = UUID().uuidString
    } catch {
      AnalyticsLogger.w("Failed to persist chunk \(chunkId)", error: error)
    }
  }

  func pendingPayloadFiles() -> [URL] {
    jsonPayloadFiles(in: pendingDirectory)
  }

  func readPayload(from fileURL: URL) -> Data? {
    do {
      let data = try Data(contentsOf: fileURL)
      // Older SDKs may have queued the vendor identifier before the upgrade.
      let key = Data(#""deviceId""#.utf8)
      guard data.range(of: key) != nil else { return data }
      let json = try JSONSerialization.jsonObject(with: data)
      guard var payload = json as? [String: Any], var device = payload["device"] as? [String: Any] else {
        return nil
      }
      guard device.removeValue(forKey: "deviceId") != nil else { return data }
      payload["device"] = device
      // Files from before the identifier removal also used the previous process's boot clock.
      if var samples = payload["samples"] as? [[String: Any]] {
        for index in samples.indices {
          let type = samples[index]["type"] as? String
          guard type == "startup" || type == "performance",
                var metrics = samples[index]["metrics"] as? [String: Double] else { continue }
          // Manual measurements use Unix milliseconds.
          if let start = metrics["performanceStartTimeMs"], start >= 1_000_000_000_000 { continue }
          StartupTiming.makeProcessRelative(&metrics, origin: nil)
          samples[index]["metrics"] = metrics
        }
        payload["samples"] = samples
      }
      return try JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys])
    } catch {
      AnalyticsLogger.w("Failed to read payload file: \(fileURL.path)", error: error)
      return nil
    }
  }

  func deletePayload(at fileURL: URL) {
    do {
      try FileManager.default.removeItem(at: fileURL)
      AnalyticsLogger.d("Deleted uploaded payload file: \(fileURL.lastPathComponent)")
    } catch {
      AnalyticsLogger.w("Failed to delete payload file: \(fileURL.path)", error: error)
    }
  }

  func readStoredPayloadFilesForDebug() -> [String: [[String: String]]] {
    return [
      "current": readDebugPayloadFiles(in: currentDirectory),
      "pending": readDebugPayloadFiles(in: pendingDirectory),
    ]
  }

  private func readDebugPayloadFiles(in directory: URL) -> [[String: String]] {
    let payloadFiles = jsonPayloadFiles(in: directory)
      .sorted { $0.lastPathComponent < $1.lastPathComponent }

    var results: [[String: String]] = []
    results.reserveCapacity(payloadFiles.count)

    for fileURL in payloadFiles {
      guard let data = try? Data(contentsOf: fileURL) else {
        AnalyticsLogger.w("Failed to read debug payload file: \(fileURL.path)")
        continue
      }
      guard let content = String(data: data, encoding: .utf8) else {
        AnalyticsLogger.w("Failed to decode debug payload file as UTF-8: \(fileURL.path)")
        continue
      }

      results.append([
        "fileName": fileURL.lastPathComponent,
        "content": content,
      ])
    }

    return results
  }

  private func jsonPayloadFiles(in directory: URL) -> [URL] {
    let urls = (try? FileManager.default.contentsOfDirectory(
      at: directory,
      includingPropertiesForKeys: [.isRegularFileKey],
      options: [.skipsHiddenFiles]
    )) ?? []
    return urls.filter { $0.pathExtension.lowercased() == "json" }
  }
}
