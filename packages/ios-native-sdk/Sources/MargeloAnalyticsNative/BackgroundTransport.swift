import Foundation
#if os(iOS)
import BackgroundTasks
#endif

final class BackgroundTransport {
  static let shared = BackgroundTransport()

  private let taskIdentifier = "com.margeloanalyticssdk.upload"
  private let endpoint = URL(string: "https://api.margelo.com/mobile-analytics/sessions")

  private init() {}

  func registerTaskIfNeeded(dataStore: DataStore, apiTokenProvider: @escaping () -> String?) {
    #if os(iOS)
    if #available(iOS 13.0, *) {
      BGTaskScheduler.shared.register(forTaskWithIdentifier: taskIdentifier, using: nil) { [weak self] task in
        self?.handleAppRefreshTask(task: task, dataStore: dataStore, apiTokenProvider: apiTokenProvider)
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
  private func handleAppRefreshTask(
    task: BGTask,
    dataStore: DataStore,
    apiTokenProvider: @escaping () -> String?
  ) {
    scheduleBackgroundUpload()
    let success = flushPending(dataStore: dataStore, apiToken: apiTokenProvider())
    task.setTaskCompleted(success: success)
  }
  #endif

  private func sendPayload(_ payload: Data, apiToken: String?) -> Bool {
    guard let endpoint else {
      return false
    }

    var request = URLRequest(url: endpoint)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    if let apiToken, !apiToken.isEmpty {
      request.setValue("Bearer \(apiToken)", forHTTPHeaderField: "Authorization")
    }
    request.httpBody = payload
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
}
