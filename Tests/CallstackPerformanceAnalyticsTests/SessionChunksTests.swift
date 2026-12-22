import XCTest
@testable import CallstackPerformanceAnalytics

final class SessionChunksTests: XCTestCase {
  func testDeviceIdentifiersAreAbsentFromNewAndQueuedSessions() throws {
    let device = DeviceInfo.collect()
    XCTAssertNil(device["deviceId"])
    let directory = FileManager.default.temporaryDirectory
    let name = UUID().uuidString
    let file = directory.appendingPathComponent(name)
    defer { try? FileManager.default.removeItem(at: file) }
    let old = Data(#"{"device":{"deviceId":"vendor","osName":"ios"},"samples":[]}"#.utf8)
    try old.write(to: file)
    let store = DataStore(directory: directory)
    let pending = store.readPayload(from: file)
    let data = try XCTUnwrap(pending)
    let json = try JSONSerialization.jsonObject(with: data)
    let payload = try XCTUnwrap(json as? [String: Any])
    let metadata = payload["device"] as? [String: String]
    XCTAssertEqual(metadata, ["osName": "ios"])
  }

  func testCheckpointSurvivesRestartWithoutReplayingSealedSamples() throws {
    let temporary = FileManager.default.temporaryDirectory
    let name = UUID().uuidString
    let directory = temporary.appendingPathComponent(name)
    defer { try? FileManager.default.removeItem(at: directory) }

    let store = DataStore(directory: directory)
    func persist(seal: Bool) {
      store.flushCurrentSessionToDisk(
        sessionId: "session",
        device: ["appStartEpochMs": 100],
        sessionMetadata: ["appStartType": "cold"],
        seal: seal
      )
    }

    store.addSample(type: "cpu", timestamp: 101, metrics: ["cpuUsagePercent": 3.5])
    persist(seal: false)
    let movedWhileActive = store.promoteStaleCurrentSessions()
    XCTAssertEqual(movedWhileActive, 0)
    let active = store.readStoredPayloadFilesForDebug()
    persist(seal: true)
    persist(seal: true)
    let sealed = store.readStoredPayloadFilesForDebug()
    XCTAssertEqual(sealed["current"]?.count, 0)
    XCTAssertEqual(sealed["pending"]?.count, 1)
    XCTAssertEqual(active["current"]?.first?["fileName"], sealed["pending"]?.first?["fileName"])

    store.addSample(type: "cpu", timestamp: 102, metrics: ["cpuUsagePercent": 4.5])
    persist(seal: false)
    let restarted = DataStore(directory: directory)
    let moved = restarted.promoteStaleCurrentSessions()
    XCTAssertEqual(moved, 1)
    let pending = restarted.pendingPayloadFiles()
    XCTAssertEqual(pending.count, 2)
    var timestamps: [Int] = []
    for file in pending {
      let data = try Data(contentsOf: file)
      let json = try JSONSerialization.jsonObject(with: data)
      let chunk = try XCTUnwrap(json as? [String: Any])
      let chunkId = try XCTUnwrap(chunk["chunkId"] as? String)
      let device = try XCTUnwrap(chunk["device"] as? [String: Int])
      let metadata = try XCTUnwrap(chunk["sessionMetadata"] as? [String: String])
      XCTAssertEqual(file.lastPathComponent, "chunk-\(chunkId).json")
      XCTAssertEqual(chunk["sessionId"] as? String, "session")
      XCTAssertEqual(device["appStartEpochMs"], 100)
      XCTAssertEqual(metadata["appStartType"], "cold")
      let samples = try XCTUnwrap(chunk["samples"] as? [[String: Any]])
      for sample in samples {
        let timestamp = try XCTUnwrap(sample["timestamp"] as? Int)
        timestamps.append(timestamp)
      }
    }
    timestamps.sort()
    XCTAssertEqual(timestamps, [101, 102])
  }

  func testOnlyMatchingSuccessfulAcknowledgmentAllowsDeletion() {
    let body = Data(#"{"chunkId":"abc","duplicate":true}"#.utf8)
    let retry = BackgroundTransport.acknowledged(status: 200, body: body, chunkId: "abc")
    let wrong = BackgroundTransport.acknowledged(status: 201, body: body, chunkId: "def")
    let noBody = BackgroundTransport.acknowledged(status: 200, body: nil, chunkId: "abc")
    let failed = BackgroundTransport.acknowledged(status: 503, body: body, chunkId: "abc")
    XCTAssertTrue(retry)
    XCTAssertFalse(wrong)
    XCTAssertFalse(noBody)
    XCTAssertFalse(failed)
  }

  func testMetricKitWindowSurvivesOnlyContinuousOptIn() {
    let temporary = FileManager.default.temporaryDirectory
    let name = UUID().uuidString
    let directory = temporary.appendingPathComponent(name)
    defer { try? FileManager.default.removeItem(at: directory) }
    let store = DataStore(directory: directory)
    let initial = store.collectionStartMs(now: 100)
    XCTAssertEqual(initial, 100)
    let restarted = DataStore(directory: directory)
    let continuous = restarted.collectionStartMs(now: 200)
    XCTAssertEqual(continuous, 100)
    restarted.discard()
    let optedInAgain = DataStore(directory: directory)
    let newPeriod = optedInAgain.collectionStartMs(now: 300)
    XCTAssertEqual(newPeriod, 300)
  }

  func testWithdrawalClearsQueuedCheckpointsAndMemory() {
    let temporary = FileManager.default.temporaryDirectory
    let name = UUID().uuidString
    let directory = temporary.appendingPathComponent(name)
    defer { try? FileManager.default.removeItem(at: directory) }
    let store = DataStore(directory: directory)
    for seal in [true, false] {
      store.addSample(type: "cpu", timestamp: 100, metrics: ["cpuUsagePercent": 1])
      store.flushCurrentSessionToDisk(sessionId: "session", device: [:], seal: seal)
    }
    let before = store.readStoredPayloadFilesForDebug()
    XCTAssertEqual(before["pending"]?.count, 1)
    XCTAssertEqual(before["current"]?.count, 1)
    store.discard()
    store.discard()
    store.flushCurrentSessionToDisk(sessionId: "session", device: [:], seal: true)
    let restarted = DataStore(directory: directory)
    let after = restarted.readStoredPayloadFilesForDebug()
    XCTAssertEqual(after["pending"]?.count, 0)
    XCTAssertEqual(after["current"]?.count, 0)
  }
}
