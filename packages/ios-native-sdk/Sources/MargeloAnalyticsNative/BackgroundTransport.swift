import Foundation
import zlib
#if os(iOS)
import BackgroundTasks
#endif

final class BackgroundTransport {
  static let shared = BackgroundTransport()

  private let taskIdentifier = "com.margeloanalyticssdk.upload"
  private let endpoint = URL(string: "https://api-preview.perfkit.io/v1/ingest/mobile")
  private let queue = DispatchQueue(label: "com.margeloanalyticssdk.backgroundtransport")
  private var didRegisterTask = false
  private var registeredDataStore: DataStore?
  private var registeredApiTokenProvider: (() -> String?)?

  private init() {}

  func preRegisterTaskIfNeeded() {
    AnalyticsLogger.d("Pre-registering background upload task if needed.")
    registerTaskIfNeeded()
  }

  func registerTaskIfNeeded(dataStore: DataStore, apiTokenProvider: @escaping () -> String?) {
    queue.sync {
      self.registeredDataStore = dataStore
      self.registeredApiTokenProvider = apiTokenProvider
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
    if #available(iOS 13.0, *) {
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

  func flushPending(dataStore: DataStore, apiToken: String?) -> Bool {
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
      if !sendPayload(payloadData, apiToken: apiToken) {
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
    let context = queue.sync { () -> (DataStore, (() -> String?))? in
      guard let dataStore = self.registeredDataStore, let apiTokenProvider = self.registeredApiTokenProvider else {
        return nil
      }
      return (dataStore, apiTokenProvider)
    }
    guard let (dataStore, apiTokenProvider) = context else {
      AnalyticsLogger.w("BG upload task missing registered context.")
      task.setTaskCompleted(success: false)
      return
    }
    let success = flushPending(dataStore: dataStore, apiToken: apiTokenProvider())
    AnalyticsLogger.i("BG upload task completed success=\(success)")
    task.setTaskCompleted(success: success)
  }
  #endif

  private func sendPayload(_ payload: Data, apiToken: String?) -> Bool {
    guard let endpoint else {
      AnalyticsLogger.w("Upload endpoint is not configured.")
      return false
    }
    guard let compressedPayload = gzipCompress(payload) else {
      AnalyticsLogger.w("Failed to gzip payload before upload.")
      return false
    }

    AnalyticsLogger.d(
      "Uploading payload bytes=\(payload.count) gzippedBytes=\(compressedPayload.count) tokenPresent=\(!(apiToken ?? "").isEmpty)"
    )

    var request = URLRequest(url: endpoint)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.setValue("gzip", forHTTPHeaderField: "Content-Encoding")
    if let apiToken, !apiToken.isEmpty {
      request.setValue(apiToken, forHTTPHeaderField: "x-api-key")
    }
    request.httpBody = compressedPayload
    request.timeoutInterval = 10

    let semaphore = DispatchSemaphore(value: 0)
    var isSuccess = false
    URLSession.shared.dataTask(with: request) { _, response, error in
      if let error {
        AnalyticsLogger.w("Upload request failed.", error: error)
      }
      if let response = response as? HTTPURLResponse {
        isSuccess = (200...299).contains(response.statusCode)
        AnalyticsLogger.d("Upload HTTP status: \(response.statusCode)")
      } else if response == nil {
        AnalyticsLogger.w("Upload response missing HTTPURLResponse.")
      }
      semaphore.signal()
    }.resume()

    let waitResult = semaphore.wait(timeout: .now() + 10)
    if waitResult == .timedOut {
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
