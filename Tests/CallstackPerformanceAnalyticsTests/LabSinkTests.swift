import Network
import XCTest
@testable import CallstackPerformanceAnalytics

/// The real sink against a host on loopback.
final class LabSinkTests: XCTestCase {
  /// The timer interval is longer than the test, so only the commands take samples.
  func testCloseSamplesBeforeAnyNetworkWork() throws {
    let host = try LabHost()
    let sink = LabSink()
    sink.start(config: LabModeConfig(host: host.url, sampleIntervalMs: 60_000, flushIntervalMs: 250))

    try host.command(1, #"{"id":1,"cmd":"open","maxMs":15000}"#)
    let closedAt = LabSink.nowMs()
    let batches = try host.close(id: 2)

    let samples = batches.flatMap { $0["samples"] as? [[String: Any]] ?? [] }
    let last = try XCTUnwrap(samples.compactMap { $0["tm"] as? Double }.first { $0 >= closedAt }, "no sample after the close")
    let firstRequest = try XCTUnwrap(host.requestTimes.first { $0 >= closedAt })
    XCTAssertLessThan(last, firstRequest)
  }

  func testEventsTheBufferDroppedAreReported() throws {
    let host = try LabHost()
    let sink = LabSink()
    sink.start(config: LabModeConfig(host: host.url, sampleIntervalMs: 60_000, flushIntervalMs: 250))

    try host.command(1, #"{"id":1,"cmd":"open","maxMs":15000}"#)
    let route = LabSink.nowMs()
    sink.recordEvent(name: "app.navigation.route-change", kind: "mark", tm: route)
    for i in 1...2000 { sink.recordEvent(name: "event-\(i)", kind: "mark", tm: route + Double(i)) }
    let batches = try host.close(id: 2)

    let lost = try XCTUnwrap(batches.compactMap { $0["lostEvents"] as? [String: Double] }.first)
    XCTAssertGreaterThanOrEqual(try XCTUnwrap(lost["count"]), 1)
    XCTAssertEqual(try XCTUnwrap(lost["from"]), route, accuracy: 0.001)
  }

  /// No window, as in an app start: no missing drain gives this loss away.
  func testEventsOfAnUploadThatFailedForGoodAreReported() throws {
    let host = try LabHost(failedPosts: 3)
    let sink = LabSink()
    let mark = LabSink.nowMs()
    sink.start(config: LabModeConfig(host: host.url, sampleIntervalMs: 60_000, flushIntervalMs: 250))
    sink.recordEvent(name: "app.fcp", kind: "native", tm: mark)
    try host.command(1, #"{"id":1,"cmd":"close"}"#)
    try host.waitForFailures()
    try host.command(2, #"{"id":2,"cmd":"open","maxMs":15000}"#)
    let batches = try host.close(id: 3)

    let lost = try XCTUnwrap(batches.compactMap { $0["lostEvents"] as? [String: Double] }.first)
    XCTAssertEqual(try XCTUnwrap(lost["from"]), mark, accuracy: 0.001)
    XCTAssertFalse(batches.contains { ($0["events"] as? [[String: Any]] ?? []).contains { $0["name"] as? String == "app.fcp" } })
  }
}

/// The `/lab` endpoints the sink talks to. Answers everything at once but `/lab/control`, which waits for `command`.
private final class LabHost {
  private let q = DispatchQueue(label: "lab-host")
  private let changed = DispatchSemaphore(value: 0)
  private let listener: NWListener
  private var poll: NWConnection?
  private var acked = 0
  private var batches: [[String: Any]] = []
  private var times: [Double] = []
  private var failedPosts: Int

  /// When each request arrived, on the clock of the samples: host and sink share the process.
  var requestTimes: [Double] { q.sync { times } }
  var url: URL { URL(string: "http://127.0.0.1:\(listener.port!.rawValue)")! }

  /// Refuses the first `failedPosts` uploads.
  init(failedPosts: Int = 0) throws {
    self.failedPosts = failedPosts
    let parameters = NWParameters.tcp
    parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
    listener = try NWListener(using: parameters)
    let ready = DispatchSemaphore(value: 0)
    listener.stateUpdateHandler = { if case .ready = $0 { ready.signal() } }
    listener.newConnectionHandler = { [weak self] connection in
      guard let self else { return }
      connection.start(queue: self.q)
      self.read(connection, Data())
    }
    listener.start(queue: q)
    guard ready.wait(timeout: .now() + 5) == .success else { throw URLError(.cannotConnectToHost) }
  }

  deinit { listener.cancel() }

  /// Answers the pending poll, then waits for the poll that acknowledges the command.
  func command(_ id: Int, _ json: String) throws {
    try wait { self.poll != nil }
    q.sync {
      reply(poll!, "200 OK", json)
      poll = nil
    }
    try wait { self.acked == id }
  }

  func waitForFailures() throws { try wait { self.failedPosts == 0 } }

  /// Closes the window and returns every batch up to the drain.
  func close(id: Int) throws -> [[String: Any]] {
    try command(id, #"{"id":\#(id),"cmd":"close"}"#)
    try wait { self.batches.contains { $0["drain"] as? Int == id } }
    return q.sync { batches }
  }

  private func wait(_ done: @escaping () -> Bool) throws {
    let deadline = DispatchTime.now() + 10
    while !q.sync(execute: done) {
      guard changed.wait(timeout: deadline) == .success else { throw URLError(.timedOut) }
    }
  }

  private func read(_ connection: NWConnection, _ buffered: Data) {
    connection.receive(minimumIncompleteLength: 1, maximumLength: 1 << 20) { [weak self] data, _, ended, error in
      guard let self, let data, error == nil else { return }
      var buffer = buffered + data
      while let used = self.handle(connection, buffer) { buffer = Data(buffer.dropFirst(used)) }
      if !ended { self.read(connection, buffer) }
    }
  }

  /// Handles the first request in `buffer`. Returns its length, or nil while it is incomplete.
  private func handle(_ connection: NWConnection, _ buffer: Data) -> Int? {
    guard let end = buffer.range(of: Data("\r\n\r\n".utf8)) else { return nil }
    let head = String(decoding: buffer[..<end.lowerBound], as: UTF8.self)
    let lines = head.components(separatedBy: "\r\n")
    let length = lines.first { $0.lowercased().hasPrefix("content-length:") }
      .flatMap { Int($0.dropFirst("content-length:".count).trimmingCharacters(in: .whitespaces)) } ?? 0
    guard buffer.count >= end.upperBound + length else { return nil }
    let body = buffer[end.upperBound..<(end.upperBound + length)]
    let target = lines[0].components(separatedBy: " ")[1]

    times.append(LabSink.nowMs())
    if target.hasPrefix("/lab/control") {
      let ack = URLComponents(string: target)?.queryItems?.first { $0.name == "ack" }?.value
      if let ack, let id = Int(ack) { acked = id }
      poll = connection
    } else if target == "/lab/ping" {
      reply(connection, "200 OK", #"{"th":1}"#)
    } else if failedPosts > 0 {
      failedPosts -= 1
      reply(connection, "503 Service Unavailable", "{}")
    } else {
      if let batch = try? JSONSerialization.jsonObject(with: body) as? [String: Any] { batches.append(batch) }
      reply(connection, "204 No Content", "")
    }
    changed.signal()
    return end.upperBound + length
  }

  private func reply(_ connection: NWConnection, _ status: String, _ body: String) {
    let head = "HTTP/1.1 \(status)\r\n" + (body.isEmpty ? "" : "Content-Type: application/json\r\nContent-Length: \(body.utf8.count)\r\n") + "\r\n"
    connection.send(content: Data((head + body).utf8), completion: .contentProcessed { _ in })
  }
}
