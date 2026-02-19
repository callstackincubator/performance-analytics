import Foundation
import zlib
#if os(iOS)
import BackgroundTasks
#endif

final class BackgroundTransport {
  static let shared = BackgroundTransport()

  private let taskIdentifier = "com.margeloanalyticssdk.upload"
  private let endpoint = URL(string: "https://api.margelo.com/mobile-analytics/sessions")
  private let queue = DispatchQueue(label: "com.margeloanalyticssdk.backgroundtransport")
  private var didRegisterTask = false
  private var registeredDataStore: DataStore?
  private var registeredApiTokenProvider: (() -> String?)?

  private init() {}

  func preRegisterTaskIfNeeded() {
    registerTaskIfNeeded()
  }

  func registerTaskIfNeeded(dataStore: DataStore, apiTokenProvider: @escaping () -> String?) {
    queue.sync {
      self.registeredDataStore = dataStore
      self.registeredApiTokenProvider = apiTokenProvider
    }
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
        return
      }
      let wasRegistered = BGTaskScheduler.shared.register(forTaskWithIdentifier: taskIdentifier, using: nil) { [weak self] task in
        self?.handleAppRefreshTask(task: task)
      }
      if !wasRegistered {
        queue.sync {
          self.didRegisterTask = false
        }
      }
    }
    #endif
  }

  func scheduleBackgroundUpload() {
    #if os(iOS)
    if #available(iOS 13.0, *) {
      let request = BGAppRefreshTaskRequest(identifier: taskIdentifier)
      request.earliestBeginDate = Date(timeIntervalSinceNow: 15 * 60)
      try? BGTaskScheduler.shared.submit(request)
    }
    #endif
  }

  func flushPending(dataStore: DataStore, apiToken: String?) -> Bool {
    let files = dataStore.pendingPayloadFiles()
    if files.isEmpty {
      return true
    }

    for file in files {
      guard let payloadData = dataStore.readPayload(from: file), sendPayload(payloadData, apiToken: apiToken) else {
        return false
      }
      dataStore.deletePayload(at: file)
    }

    return true
  }

  #if os(iOS)
  @available(iOS 13.0, *)
  private func handleAppRefreshTask(task: BGTask) {
    scheduleBackgroundUpload()
    let context = queue.sync { () -> (DataStore, (() -> String?))? in
      guard let dataStore = self.registeredDataStore, let apiTokenProvider = self.registeredApiTokenProvider else {
        return nil
      }
      return (dataStore, apiTokenProvider)
    }
    guard let (dataStore, apiTokenProvider) = context else {
      task.setTaskCompleted(success: false)
      return
    }
    let success = flushPending(dataStore: dataStore, apiToken: apiTokenProvider())
    task.setTaskCompleted(success: success)
  }
  #endif

  private func sendPayload(_ payload: Data, apiToken: String?) -> Bool {
    guard let endpoint else {
      return false
    }
    guard let compressedPayload = gzipCompress(payload) else {
      return false
    }

    var request = URLRequest(url: endpoint)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.setValue("gzip", forHTTPHeaderField: "Content-Encoding")
    if let apiToken, !apiToken.isEmpty {
      request.setValue("Bearer \(apiToken)", forHTTPHeaderField: "Authorization")
    }
    request.httpBody = compressedPayload
    request.timeoutInterval = 10

    let semaphore = DispatchSemaphore(value: 0)
    var isSuccess = false
    URLSession.shared.dataTask(with: request) { _, response, _ in
      if let response = response as? HTTPURLResponse {
        isSuccess = (200...299).contains(response.statusCode)
      }
      semaphore.signal()
    }.resume()

    _ = semaphore.wait(timeout: .now() + 10)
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
