import Foundation

final class DataStore {
  private let lock = NSLock()
  private var inMemorySamples: [[String: Any]] = []

  private lazy var analyticsDirectory: URL = {
    let directory = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
      .appendingPathComponent("margelo-analytics", isDirectory: true)
    try? FileManager.default.createDirectory(
      at: directory,
      withIntermediateDirectories: true,
      attributes: nil
    )
    return directory
  }()

  private lazy var currentDirectory: URL = {
    let directory = analyticsDirectory
      .appendingPathComponent("current", isDirectory: true)
    try? FileManager.default.createDirectory(
      at: directory,
      withIntermediateDirectories: true,
      attributes: nil
    )
    return directory
  }()

  private lazy var pendingDirectory: URL = {
    let directory = analyticsDirectory
      .appendingPathComponent("pending", isDirectory: true)
    try? FileManager.default.createDirectory(
      at: directory,
      withIntermediateDirectories: true,
      attributes: nil
    )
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

  func promoteStaleCurrentSessions(activeSessionId: String?) {
    let activeFileName = activeSessionId.map { sessionFileName(sessionId: $0) }
    let currentFiles = (try? FileManager.default.contentsOfDirectory(
      at: currentDirectory,
      includingPropertiesForKeys: [.isRegularFileKey],
      options: [.skipsHiddenFiles]
    )) ?? []

    for fileURL in currentFiles {
      guard fileURL.pathExtension.lowercased() == "json" else {
        continue
      }
      if let activeFileName, fileURL.lastPathComponent == activeFileName {
        continue
      }

      let pendingFileURL = pendingDirectory.appendingPathComponent(fileURL.lastPathComponent)
      if FileManager.default.fileExists(atPath: pendingFileURL.path) {
        try? FileManager.default.removeItem(at: pendingFileURL)
      }
      do {
        try FileManager.default.moveItem(at: fileURL, to: pendingFileURL)
      } catch {
        // Ignore promotion errors; a future app start can retry.
      }
    }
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
      return
    }

    try? data.write(to: sessionFileURL, options: .atomic)
  }

  func pendingPayloadFiles() -> [URL] {
    let urls = (try? FileManager.default.contentsOfDirectory(
      at: pendingDirectory,
      includingPropertiesForKeys: [.isRegularFileKey],
      options: [.skipsHiddenFiles]
    )) ?? []
    return urls.filter { $0.pathExtension.lowercased() == "json" }
  }

  func readPayload(from fileURL: URL) -> Data? {
    try? Data(contentsOf: fileURL)
  }

  func deletePayload(at fileURL: URL) {
    try? FileManager.default.removeItem(at: fileURL)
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
      guard let data = try? Data(contentsOf: fileURL),
            let content = String(data: data, encoding: .utf8)
      else {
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
