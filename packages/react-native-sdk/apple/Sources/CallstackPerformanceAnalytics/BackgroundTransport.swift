import Foundation
import zlib
#if os(iOS)
import BackgroundTasks
#endif

private final class UploadDelegate: NSObject, URLSessionTaskDelegate {
  func urlSession(_ session: URLSession, task: URLSessionTask,
                  willPerformHTTPRedirection response: HTTPURLResponse,
                  newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
    completionHandler(nil)
  }
}

final class BackgroundTransport {
  private let delegate = UploadDelegate()
  private lazy var session = URLSession(configuration: .ephemeral, delegate: delegate, delegateQueue: nil)

  #if DEBUG
  static let debugBuild = true
  #else
  static let debugBuild = false
  #endif

  static func allowsHost(_ url: URL, debug: Bool = debugBuild) -> Bool {
    guard let host = url.host, !host.isEmpty, url.user == nil, url.password == nil,
          url.query == nil, url.fragment == nil else { return false }
    let scheme = url.scheme?.lowercased()
    return scheme == "https" || (debug && scheme == "http")
  }

  static let shared = BackgroundTransport()

  private let taskIdentifier = "com.margeloanalyticssdk.upload"
  private let queue = DispatchQueue(label: "com.margeloanalyticssdk.backgroundtransport")
  private let uploadQueue = DispatchQueue(label: "com.margeloanalyticssdk.upload", qos: .utility)
  private var didRegisterTask = false
  private var activeTask: URLSessionDataTask?
  private var registeredDataStore: DataStore?
  private var registeredHost: URL?
  private var registeredApiKey: String?

  private init() {}

  func cancelUploads() {
    queue.sync {
      registeredDataStore = nil
      registeredHost = nil
      registeredApiKey = nil
      activeTask?.cancel()
      activeTask = nil
      #if os(iOS)
      BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: taskIdentifier)
      #endif
    }
  }

  func preRegisterTaskIfNeeded() {
    AnalyticsLogger.d("Pre-registering background upload task if needed.")
    registerTaskIfNeeded()
  }

  func registerTaskIfNeeded(dataStore: DataStore, host: URL, apiKey: String) {
    queue.sync {
      self.registeredDataStore = dataStore
      self.registeredHost = host
      self.registeredApiKey = apiKey
    }
    AnalyticsLogger.d("Registered upload context (dataStore + token provider).")
    registerTaskIfNeeded()
  }

  private func registerTaskIfNeeded() {
    #if os(iOS)
    if #available(iOS 13.0, *) {
      let shouldRegister = queue.sync { () -> Bool in
        if self.didRegisterTask {
          return false
        }
        self.didRegisterTask = true
        return true
      }
      guard shouldRegister else {
        AnalyticsLogger.d("Background upload task already registered.")
        return
      }
      let wasRegistered = BGTaskScheduler.shared.register(forTaskWithIdentifier: taskIdentifier, using: nil) { [weak self] task in
        self?.handleAppRefreshTask(task: task)
      }
      if !wasRegistered {
        queue.sync {
          self.didRegisterTask = false
        }
        AnalyticsLogger.w("Failed to register background task identifier=\(taskIdentifier).")
      } else {
        AnalyticsLogger.i("Registered background upload task identifier=\(taskIdentifier).")
      }
    }
    #endif
  }

  func scheduleBackgroundUpload() {
    #if os(iOS)
    queue.sync {
      guard registeredDataStore != nil else { return }
      let request = BGAppRefreshTaskRequest(identifier: taskIdentifier)
      request.earliestBeginDate = Date(timeIntervalSinceNow: 15 * 60)
      do {
        try BGTaskScheduler.shared.submit(request)
        AnalyticsLogger.d("Scheduled BGAppRefreshTask identifier=\(taskIdentifier) earliestInSeconds=900")
      } catch {
        AnalyticsLogger.w("Failed to schedule BGAppRefreshTask identifier=\(taskIdentifier)", error: error)
      }
    }
    #endif
  }

  func requestUpload(dataStore: DataStore, host: URL, apiKey: String) {
    uploadQueue.async {
      let success = self.flushPending(dataStore: dataStore, host: host, apiKey: apiKey)
      if !success { self.scheduleBackgroundUpload() }
    }
  }

  private func flushPending(dataStore: DataStore, host: URL, apiKey: String) -> Bool {
    let files = dataStore.pendingPayloadFiles()
    if files.isEmpty {
      AnalyticsLogger.d("No pending payload files to upload.")
      return true
    }

    for file in files {
      AnalyticsLogger.d("Uploading payload file: \(file.lastPathComponent)")
      guard let payloadData = dataStore.readPayload(from: file) else {
        AnalyticsLogger.w("Upload aborted. Failed reading payload file: \(file.lastPathComponent)")
        return false
      }
      let name = file.deletingPathExtension().lastPathComponent
      let chunkId = name.hasPrefix("chunk-") ? String(name.dropFirst("chunk-".count)) : nil
      let sent = sendPayload(payloadData, store: dataStore, host: host, apiKey: apiKey, chunkId: chunkId)
      if !sent {
        AnalyticsLogger.w("Upload failed for payload file: \(file.lastPathComponent)")
        return false
      }
      dataStore.deletePayload(at: file)
    }

    AnalyticsLogger.i("Uploaded \(files.count) payload file(s).")
    return true
  }

  #if os(iOS)
  @available(iOS 13.0, *)
  private func handleAppRefreshTask(task: BGTask) {
    AnalyticsLogger.i("BG upload task launched.")
    task.expirationHandler = {
      AnalyticsLogger.w("BG upload task expired before completion.")
    }
    scheduleBackgroundUpload()
    let context = queue.sync { () -> (DataStore, URL, String)? in
      guard let dataStore = self.registeredDataStore, let host = self.registeredHost, let apiKey = self.registeredApiKey else {
        return nil
      }
      return (dataStore, host, apiKey)
    }
    guard let (dataStore, host, apiKey) = context else {
      AnalyticsLogger.w("BG upload task missing registered context.")
      task.setTaskCompleted(success: false)
      return
    }
    uploadQueue.async {
      let success = self.flushPending(dataStore: dataStore, host: host, apiKey: apiKey)
      task.setTaskCompleted(success: success)
    }
  }
  #endif

  private struct Acknowledgment: Decodable {
    let chunkId: String
  }

  static func acknowledged(status: Int, body: Data?, chunkId: String?) -> Bool {
    guard (200...299).contains(status) else { return false }
    guard let chunkId else { return true }
    guard let body else { return false }
    let decoder = JSONDecoder()
    let acknowledgment = try? decoder.decode(Acknowledgment.self, from: body)
    return acknowledgment?.chunkId == chunkId
  }

  private func sendPayload(_ payload: Data, store: DataStore, host: URL, apiKey: String, chunkId: String?) -> Bool {
    let route = chunkId == nil ? "api/v1/sessions" : "api/v1/sessions/chunks"
    let endpoint = host.appendingPathComponent(route)
    guard let compressedPayload = gzipCompress(payload) else {
      AnalyticsLogger.w("Failed to gzip payload before upload.")
      return false
    }

    AnalyticsLogger.d(
      "Uploading payload bytes=\(payload.count) gzippedBytes=\(compressedPayload.count) tokenPresent=\(!apiKey.isEmpty)"
    )

    var request = URLRequest(url: endpoint)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.setValue("gzip", forHTTPHeaderField: "Content-Encoding")
    request.setValue(apiKey, forHTTPHeaderField: "x-api-key")
    request.httpBody = compressedPayload
    request.timeoutInterval = 10

    let semaphore = DispatchSemaphore(value: 0)
    var isSuccess = false
    let task = session.dataTask(with: request) { body, response, error in
      if let error {
        AnalyticsLogger.w("Upload request failed.", error: error)
      } else if let response = response as? HTTPURLResponse {
        isSuccess = Self.acknowledged(status: response.statusCode, body: body, chunkId: chunkId)
        AnalyticsLogger.d("Upload HTTP status: \(response.statusCode)")
      } else if response == nil {
        AnalyticsLogger.w("Upload response missing HTTPURLResponse.")
      }
      semaphore.signal()
    }
    let started = queue.sync {
      guard registeredDataStore === store else { return false }
      activeTask = task
      task.resume()
      return true
    }
    guard started else { return false }
    defer { queue.sync { activeTask = nil } }

    let waitResult = semaphore.wait(timeout: .now() + 10)
    if waitResult == .timedOut {
      task.cancel()
      AnalyticsLogger.w("Upload request timed out waiting for completion.")
      return false
    }

    return isSuccess
  }

  private func gzipCompress(_ payload: Data) -> Data? {
    var stream = z_stream()
    let initResult = deflateInit2_(
      &stream,
      Z_DEFAULT_COMPRESSION,
      Z_DEFLATED,
      MAX_WBITS + 16,
      8,
      Z_DEFAULT_STRATEGY,
      ZLIB_VERSION,
      Int32(MemoryLayout<z_stream>.size)
    )
    guard initResult == Z_OK else {
      AnalyticsLogger.w("gzip deflateInit2 failed status=\(initResult)")
      return nil
    }
    defer {
      deflateEnd(&stream)
    }

    let chunkSize = 16_384
    let outputBuffer = UnsafeMutablePointer<UInt8>.allocate(capacity: chunkSize)
    defer {
      outputBuffer.deallocate()
    }

    var compressed = Data()
    let result = payload.withUnsafeBytes { buffer -> Bool in
      stream.next_in = UnsafeMutablePointer<Bytef>(mutating: buffer.bindMemory(to: Bytef.self).baseAddress)
      stream.avail_in = uInt(buffer.count)

      while true {
        stream.next_out = outputBuffer
        stream.avail_out = uInt(chunkSize)

        let status = deflate(&stream, Z_FINISH)
        if status != Z_OK && status != Z_STREAM_END {
          AnalyticsLogger.w("gzip deflate failed status=\(status)")
          return false
        }

        let bytesProduced = chunkSize - Int(stream.avail_out)
        if bytesProduced > 0 {
          compressed.append(outputBuffer, count: bytesProduced)
        }

        if status == Z_STREAM_END {
          break
        }
      }
      return true
    }

    return result ? compressed : nil
  }
}
