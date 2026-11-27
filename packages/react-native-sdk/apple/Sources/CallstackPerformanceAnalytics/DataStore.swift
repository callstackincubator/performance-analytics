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

  init() {
    AnalyticsLogger.d("Initialized DataStore.")
  }

  private lazy var analyticsDirectory: URL = {
    let directory = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
      .appendingPathComponent("margelo-analytics", isDirectory: true)
    do {
      try FileManager.default.createDirectory(
        at: directory,
        withIntermediateDirectories: true,
        attributes: nil
      )
    } catch {
      AnalyticsLogger.w("Failed to create analytics directory: \(directory.path)", error: error)
    }
    return directory
  }()

  private lazy var currentDirectory: URL = {
    let directory = analyticsDirectory
      .appendingPathComponent("current", isDirectory: true)
    do {
      try FileManager.default.createDirectory(
        at: directory,
        withIntermediateDirectories: true,
        attributes: nil
      )
    } catch {
      AnalyticsLogger.w("Failed to create current directory: \(directory.path)", error: error)
    }
    return directory
  }()

  private lazy var pendingDirectory: URL = {
    let directory = analyticsDirectory
      .appendingPathComponent("pending", isDirectory: true)
    do {
      try FileManager.default.createDirectory(
        at: directory,
        withIntermediateDirectories: true,
        attributes: nil
      )
    } catch {
      AnalyticsLogger.w("Failed to create pending directory: \(directory.path)", error: error)
    }
    return directory
  }()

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

  func promoteStaleCurrentSessions(activeSessionId: String?) -> Int {
    let activeFileName = activeSessionId.map { sessionFileName(sessionId: $0) }
    let currentFiles = (try? FileManager.default.contentsOfDirectory(
      at: currentDirectory,
      includingPropertiesForKeys: [.isRegularFileKey],
      options: [.skipsHiddenFiles]
    )) ?? []
    var movedFiles = 0

    for fileURL in currentFiles {
      guard fileURL.pathExtension.lowercased() == "json" else {
        continue
      }
      if let activeFileName, fileURL.lastPathComponent == activeFileName {
        continue
      }

      let pendingFileURL = pendingDirectory.appendingPathComponent(fileURL.lastPathComponent)
      if FileManager.default.fileExists(atPath: pendingFileURL.path) {
        do {
          try FileManager.default.removeItem(at: pendingFileURL)
        } catch {
          AnalyticsLogger.w("Failed to replace pending payload: \(pendingFileURL.lastPathComponent)", error: error)
        }
      }
      do {
        try FileManager.default.moveItem(at: fileURL, to: pendingFileURL)
        movedFiles += 1
        AnalyticsLogger.d("Promoted completed session file to pending: \(fileURL.lastPathComponent)")
      } catch {
        // Ignore promotion errors; a future app start can retry.
        AnalyticsLogger.w("Failed to promote session file to pending: \(fileURL.lastPathComponent)", error: error)
      }
    }

    return movedFiles
  }

  func flushCurrentSessionToDisk(
    sessionId: String,
    device: [String: Any],
    sessionMetadata: [String: Any] = [:]
  ) {
    lock.lock()
    let bufferedSamples = inMemorySamples
    inMemorySamples.removeAll()
    lock.unlock()

    guard !bufferedSamples.isEmpty else {
      AnalyticsLogger.d("Session flush skipped: no buffered samples.")
      return
    }

    let sessionFileURL = currentSessionFileURL(sessionId: sessionId)
    var mergedSamples = readSamplesFromPayload(fileURL: sessionFileURL)
    mergedSamples.append(contentsOf: bufferedSamples)

    var payload: [String: Any] = [
      "sessionId": sessionId,
      "device": device,
      "samples": mergedSamples,
    ]
    if !sessionMetadata.isEmpty {
      payload["sessionMetadata"] = sessionMetadata
    }

    guard let data = try? JSONSerialization.data(withJSONObject: payload) else {
      AnalyticsLogger.w("Failed to serialize session payload for sessionId=\(sessionId)")
      return
    }

    do {
      try data.write(to: sessionFileURL, options: .atomic)
      AnalyticsLogger.d(
        "Flushed \(bufferedSamples.count) samples to \(sessionFileURL.lastPathComponent) (total \(mergedSamples.count))"
      )
    } catch {
      AnalyticsLogger.w("Failed to write session payload: \(sessionFileURL.path)", error: error)
    }
  }

  func pendingPayloadFiles() -> [URL] {
    let urls = (try? FileManager.default.contentsOfDirectory(
      at: pendingDirectory,
      includingPropertiesForKeys: [.isRegularFileKey],
      options: [.skipsHiddenFiles]
    )) ?? []
    let files = urls.filter { $0.pathExtension.lowercased() == "json" }
    AnalyticsLogger.d("Pending upload files: \(files.count)")
    return files
  }

  func readPayload(from fileURL: URL) -> Data? {
    do {
      return try Data(contentsOf: fileURL)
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

  private func sessionFileName(sessionId: String) -> String {
    return "session-\(sessionId).json"
  }

  private func currentSessionFileURL(sessionId: String) -> URL {
    return currentDirectory.appendingPathComponent(sessionFileName(sessionId: sessionId))
  }

  private func readSamplesFromPayload(fileURL: URL) -> [[String: Any]] {
    guard let payloadData = try? Data(contentsOf: fileURL),
          let jsonObject = try? JSONSerialization.jsonObject(with: payloadData),
          let payload = jsonObject as? [String: Any],
          let samples = payload["samples"] as? [[String: Any]]
    else {
      return []
    }
    return samples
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
