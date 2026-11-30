package com.margelo.nitro.callstack.analytics

import com.callstack.performanceanalytics.ThreadBenchmark

class HybridThreadBenchmark(name: String) : HybridThreadBenchmarkSpec() {
  private val window = ThreadBenchmark(name)

  override fun end(): ThreadBenchmarkResult {
    val result = window.end()
    val threadId = result.threadId.toDouble()
    val instructions = result.instructions?.toDouble()
    val cycles = result.cycles?.toDouble()
    val enabledNs = result.timeEnabledNs?.toDouble()
    val runningNs = result.timeRunningNs?.toDouble()
    val errno = result.counterErrno?.toDouble()
    return ThreadBenchmarkResult(
      name = result.name,
      threadId = threadId,
      elapsedMs = result.elapsedMs,
      threadCpuMs = result.threadCpuMs,
      countersAvailable = result.countersAvailable,
      instructions = instructions,
      cycles = cycles,
      timeEnabledNs = enabledNs,
      timeRunningNs = runningNs,
      counterErrno = errno
    )
  }

  companion object : HybridThreadBenchmarkSpec.Companion {
    override fun constructor(name: String) = HybridThreadBenchmark(name)
  }
}
