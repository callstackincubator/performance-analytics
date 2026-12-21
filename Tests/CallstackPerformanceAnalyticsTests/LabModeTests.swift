import XCTest
@testable import CallstackPerformanceAnalytics

/// Both gates. Run twice: plain, and with `CALLSTACK_REGRESSION_LAB=1` (compiles the flag in). `testCompiledInMatchesBuild`
/// pins which build flavour the run is.
final class LabModeTests: XCTestCase {
  private let host = "http://192.168.1.5:7777"
  private var warnings: [String] = []

  private func resolve(
    compiledIn: Bool, args: [String] = [], env: [String: String] = [:],
    plist: [String: Any] = [:], overrides: LabOverrides? = nil
  ) -> LabModeConfig? {
    LabMode.resolve(compiledIn: compiledIn, arguments: args, environment: env, infoPlist: plist,
                    overrides: overrides, warn: { self.warnings.append($0) })
  }

  func testCompiledInMatchesBuild() {
    let flagged = ProcessInfo.processInfo.environment["CALLSTACK_REGRESSION_LAB"] == "1"
    XCTAssertEqual(LabMode.compiledIn, flagged)
  }

  // MARK: Without the flag: exactly as before

  func testNoFlagNeverEnablesLabEvenWithHost() {
    XCTAssertNil(resolve(compiledIn: false, env: [LabMode.hostKey: host]))
    XCTAssertNil(resolve(compiledIn: false, args: ["-CALLSTACK_REGRESSION_LAB_HOST", host]))
    XCTAssertNil(resolve(compiledIn: false, plist: [LabMode.plistHostKey: host]))
    XCTAssertFalse(warnings.isEmpty, "requesting lab without the flag must warn")
  }

  func testNoFlagKeepsDefaultFloorAndNoSink() {
    XCTAssertEqual(LabMode.clampNormalInterval(100), 1_000)
    XCTAssertEqual(LabMode.clampNormalInterval(10_000), 10_000)
    let ignored = resolve(compiledIn: false, env: [LabMode.hostKey: host],
                          overrides: LabOverrides(sampleIntervalMs: 100, metrics: ["cpu"]))
    XCTAssertNil(ignored)
  }

  func testNoFlagNoHostIsSilent() {
    XCTAssertNil(resolve(compiledIn: false))
    XCTAssertTrue(warnings.isEmpty)
  }

  func testBuildWithoutFlagHasNoActiveSink() {
    guard !LabMode.compiledIn else { return }
    XCTAssertNil(LabMode.resolve(environment: [LabMode.hostKey: host], warn: { _ in }))
    XCTAssertFalse(LabSink.shared.isActive)
  }

  func testEventsAreDroppedWithoutAnActiveSink() {
    guard !LabMode.compiledIn else { return }
    LabSink.shared.recordEvent(name: "app.fcp", kind: "native", tm: 1, startMs: 0, durationMs: 1)
    AnalyticsSDK.shared.labEvent(name: "x", kind: "measure", startMs: 0, durationMs: 1)
    XCTAssertFalse(LabSink.shared.isActive)
    XCTAssertFalse(AnalyticsSDK.shared.labEnabled)
  }

  // MARK: With the flag

  func testFlagWithoutHostStaysOffAndWarns() {
    XCTAssertNil(resolve(compiledIn: true))
    XCTAssertEqual(warnings.count, 1)
  }

  func testHostSourcesAndPrecedence() {
    XCTAssertEqual(resolve(compiledIn: true, env: [LabMode.hostKey: host])?.host.absoluteString, host)
    XCTAssertEqual(resolve(compiledIn: true, plist: [LabMode.plistHostKey: host])?.host.absoluteString, host)
    let cfg = resolve(compiledIn: true, args: ["-CALLSTACK_REGRESSION_LAB_HOST", "http://10.0.0.2:1"],
                      env: [LabMode.hostKey: host], plist: [LabMode.plistHostKey: "http://x:2"])
    XCTAssertEqual(cfg?.host.absoluteString, "http://10.0.0.2:1")
  }

  func testHostIsReducedToOriginAndValidated() {
    XCTAssertEqual(resolve(compiledIn: true, env: [LabMode.hostKey: "http://u:p@h:7777/a?b=1#c"])?.host.absoluteString, "http://h:7777")
    XCTAssertNil(resolve(compiledIn: true, env: [LabMode.hostKey: "ftp://h:1"]))
    XCTAssertNil(resolve(compiledIn: true, env: [LabMode.hostKey: "not a url"]))
  }

  func testDefaultsAndFloor() {
    let cfg = resolve(compiledIn: true, env: [LabMode.hostKey: host])
    XCTAssertEqual(cfg?.sampleIntervalMs, 100)
    XCTAssertEqual(cfg?.flushIntervalMs, 250)
    XCTAssertTrue(warnings.isEmpty)
    XCTAssertEqual(LabMode.clampLabInterval(10), 100)
    XCTAssertEqual(LabMode.clampLabInterval(500), 500)
    let low = resolve(compiledIn: true, env: [LabMode.hostKey: host], overrides: LabOverrides(sampleIntervalMs: 5, metrics: nil))
    XCTAssertEqual(low?.sampleIntervalMs, 100)
  }

  func testIntervalFromLaunchArgumentBeatsEnv() {
    let a = resolve(compiledIn: true, args: ["-CALLSTACK_REGRESSION_LAB_INTERVAL_MS", "500"], env: [LabMode.hostKey: host, LabMode.intervalKey: "250"])
    XCTAssertEqual(a?.sampleIntervalMs, 500)
    XCTAssertEqual(resolve(compiledIn: true, env: [LabMode.hostKey: host, LabMode.intervalKey: "250"])?.sampleIntervalMs, 250)
    XCTAssertEqual(resolve(compiledIn: true, args: ["-CALLSTACK_REGRESSION_LAB_INTERVAL_MS", "junk"], env: [LabMode.hostKey: host])?.sampleIntervalMs, 100)
  }

  func testScreenAwakeOnlyWhenAsked() {
    XCTAssertEqual(resolve(compiledIn: true, env: [LabMode.hostKey: host])?.screenAwake, false)
    XCTAssertEqual(resolve(compiledIn: true, args: ["-CALLSTACK_REGRESSION_LAB_SCREEN_AWAKE", "1"], env: [LabMode.hostKey: host])?.screenAwake, true)
    XCTAssertEqual(resolve(compiledIn: true, args: ["-CALLSTACK_REGRESSION_LAB_SCREEN_AWAKE", "0"], env: [LabMode.hostKey: host])?.screenAwake, false)
    XCTAssertEqual(resolve(compiledIn: true, env: [LabMode.hostKey: host, LabMode.screenAwakeKey: "1"])?.screenAwake, true)
  }

  func testPartialFilterWarnsWithoutDisablingLabIsolation() {
    let env = [LabMode.hostKey: host, LabMode.metricsKey: "memory"]
    XCTAssertNotNil(resolve(compiledIn: true, env: env))
    XCTAssertEqual(warnings.count, 1)
    XCTAssertTrue(warnings[0].contains("CPU and memory"))
  }

  func testMetricArgumentAndOverridesTakePrecedenceOverEnvironment() {
    let args = ["-CALLSTACK_REGRESSION_LAB_METRICS", "cpu, memory"]
    let env = [LabMode.hostKey: host, LabMode.metricsKey: "memory"]
    XCTAssertNotNil(resolve(compiledIn: true, args: args, env: env))
    XCTAssertTrue(warnings.isEmpty)
    let empty = LabOverrides(sampleIntervalMs: nil, metrics: [])
    XCTAssertNotNil(resolve(compiledIn: true, args: args, env: env, overrides: empty))
    XCTAssertEqual(warnings.count, 1)
  }

  // MARK: Collectors

  func testCumulativeCPUIncludesThreadsThatExitedBetweenReads() throws {
    let before = try XCTUnwrap(MetricsCollector.collectCumulativeCPUTimeMs())
    var thread: pthread_t?
    let result = pthread_create(&thread, nil, { _ in
      let start = clock_gettime_nsec_np(CLOCK_THREAD_CPUTIME_ID)
      while clock_gettime_nsec_np(CLOCK_THREAD_CPUTIME_ID) - start < 30_000_000 {}
      return nil
    }, nil)
    XCTAssertEqual(result, 0)
    XCTAssertEqual(pthread_join(try XCTUnwrap(thread), nil), 0)
    let after = try XCTUnwrap(MetricsCollector.collectCumulativeCPUTimeMs())
    XCTAssertGreaterThanOrEqual(after - before, 29)
  }

  func testCumulativeCPUDoesNotRegressWhileWorkersExit() throws {
    var previous = try XCTUnwrap(MetricsCollector.collectCumulativeCPUTimeMs())
    var largestDrop = 0.0
    for _ in 0..<60 {
      let worker = Thread {
        let start = clock_gettime_nsec_np(CLOCK_THREAD_CPUTIME_ID)
        while clock_gettime_nsec_np(CLOCK_THREAD_CPUTIME_ID) - start < 4_000_000 {}
      }
      worker.start()
      let start = clock_gettime_nsec_np(CLOCK_UPTIME_RAW)
      repeat {
        let current = try XCTUnwrap(MetricsCollector.collectCumulativeCPUTimeMs())
        largestDrop = max(largestDrop, previous - current)
        previous = current
      } while clock_gettime_nsec_np(CLOCK_UPTIME_RAW) - start < 5_000_000
    }
    // User and system counters are rounded to microseconds.
    XCTAssertLessThanOrEqual(largestDrop, 0.002)
  }

  func testCumulativeCPUIsMonotonic() {
    guard let a = MetricsCollector.collectCumulativeCPUTimeMs() else { return XCTFail("no cpu") }
    var x = 0.0
    for i in 0..<2_000_000 { x += sin(Double(i)) }
    XCTAssertNotEqual(x, 1)
    guard let b = MetricsCollector.collectCumulativeCPUTimeMs() else { return XCTFail("no cpu") }
    XCTAssertGreaterThan(b, a)
    XCTAssertGreaterThan(MetricsCollector.collectPhysFootprintBytes() ?? 0, 0)
  }
}
