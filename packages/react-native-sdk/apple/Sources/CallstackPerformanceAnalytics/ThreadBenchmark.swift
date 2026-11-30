import Darwin
import Foundation

/// Measures one named window on the calling OS thread.
@objc(PKThreadBenchmark)
public final class ThreadBenchmark: NSObject {
  private let name: String
  private let owner: UInt64
  private let startNs: UInt64
  private let startCPUNs: UInt64
  private var ended = false

  @objc(initWithName:error:)
  public init(name: String) throws {
    let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { throw WindowError.emptyName }
    self.name = name
    owner = try Self.currentThreadID()
    startNs = clock_gettime_nsec_np(CLOCK_MONOTONIC)
    startCPUNs = clock_gettime_nsec_np(CLOCK_THREAD_CPUTIME_ID)
  }

  @objc(endWithError:)
  public func end() throws -> ThreadBenchmarkResult {
    let caller = try Self.currentThreadID()
    guard caller == owner else { throw WindowError.wrongThread }
    guard !ended else { throw WindowError.alreadyEnded }
    let cpuNs = clock_gettime_nsec_np(CLOCK_THREAD_CPUTIME_ID) - startCPUNs
    let elapsedNs = clock_gettime_nsec_np(CLOCK_MONOTONIC) - startNs
    ended = true
    let elapsedMs = Double(elapsedNs) / 1e6
    let threadCpuMs = Double(cpuNs) / 1e6
    return ThreadBenchmarkResult(name: name, threadId: owner, elapsedMs: elapsedMs, threadCpuMs: threadCpuMs)
  }

  private static func currentThreadID() throws -> UInt64 {
    var tid: UInt64 = 0
    let status = pthread_threadid_np(nil, &tid)
    guard status == 0 else { throw NSError(domain: NSPOSIXErrorDomain, code: Int(status)) }
    return tid
  }

  private enum WindowError: LocalizedError {
    case emptyName, wrongThread, alreadyEnded
    var errorDescription: String? {
      switch self {
      case .emptyName: return "Benchmark windows require a name."
      case .wrongThread: return "End the benchmark on the thread that started it."
      case .alreadyEnded: return "The benchmark window has ended."
      }
    }
  }
}

@objc(PKThreadBenchmarkResult)
@objcMembers public final class ThreadBenchmarkResult: NSObject {
  public let name: String
  public let threadId: UInt64
  public let elapsedMs: Double
  public let threadCpuMs: Double
  public let countersAvailable = false
  public let counterErrno = ENOTSUP

  fileprivate init(name: String, threadId: UInt64, elapsedMs: Double, threadCpuMs: Double) {
    self.name = name
    self.threadId = threadId
    self.elapsedMs = elapsedMs
    self.threadCpuMs = threadCpuMs
  }
}
