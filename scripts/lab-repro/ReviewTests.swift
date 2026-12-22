import XCTest
@testable import CallstackPerformanceAnalytics

final class ReviewTests: XCTestCase {
  func testLabDelivery() async throws {
    let environment = ProcessInfo.processInfo.environment
    let port = try XCTUnwrap(environment["LAB_REVIEW_PORT"])
    let url = URL(string: "http://127.0.0.1:\(port)")
    let host = try XCTUnwrap(url)
    let config = LabModeConfig(host: host, sampleIntervalMs: 100, flushIntervalMs: 250)
    let sink = LabSink.shared
    sink.start(config: config)

    // The host runs three idle windows and opens a fourth for the burst.
    let session = URLSession.shared
    let ready = host.appendingPathComponent("ready")
    _ = try await session.data(from: ready)

    let route = LabSink.nowMs()
    sink.recordEvent(name: "app.navigation.route-change", kind: "mark", tm: route)
    for index in 1...1999 {
      let stamp = LabSink.nowMs()
      sink.recordEvent(name: "event-\(index)", kind: "mark", tm: stamp)
    }
    try await Task.sleep(nanoseconds: 150_000_000)
    let end = LabSink.nowMs()
    let start = end - 20
    sink.recordEvent(name: "visible", kind: "measure", tm: end, startMs: start, durationMs: 20)
    let elapsed = end - route
    let finish = host.appendingPathComponent("finish")
    var request = URLRequest(url: finish)
    request.setValue(String(elapsed), forHTTPHeaderField: "X-Elapsed-Ms")
    _ = try await session.data(for: request)
  }
}
