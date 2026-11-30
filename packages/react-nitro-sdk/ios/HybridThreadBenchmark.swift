internal import class CallstackPerformanceAnalytics.ThreadBenchmark
internal import NitroModules

final class HybridThreadBenchmark: HybridThreadBenchmarkSpec {
  private let window: ThreadBenchmark

  init(name: String) throws {
    window = try ThreadBenchmark(name: name)
    try super.init()
  }

  func end() throws -> ThreadBenchmarkResult {
    let result = try window.end()
    let tid = Double(result.threadId)
    let errno = Double(result.counterErrno)
    return ThreadBenchmarkResult(
      name: result.name, threadId: tid, elapsedMs: result.elapsedMs,
      threadCpuMs: result.threadCpuMs, countersAvailable: result.countersAvailable,
      instructions: nil, cycles: nil, timeEnabledNs: nil, timeRunningNs: nil,
      counterErrno: errno)
  }
}
