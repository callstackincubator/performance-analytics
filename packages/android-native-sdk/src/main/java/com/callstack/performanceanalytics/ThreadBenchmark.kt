package com.callstack.performanceanalytics

import android.os.Process
import com.facebook.jni.HybridData
import com.facebook.soloader.nativeloader.NativeLoader
import com.facebook.soloader.nativeloader.SystemDelegate

/** An explicit measurement of the OS thread that constructs this window. */
class ThreadBenchmark(val name: String) : AutoCloseable {
  private val owner = Thread.currentThread()
  private val threadId = Process.myTid()
  private val mHybridData: HybridData

  init {
    require(name.isNotBlank()) { "Benchmark windows require a name." }
    mHybridData = initHybrid()
  }

  @Synchronized
  fun end(): Result {
    val caller = Thread.currentThread()
    check(caller === owner) { "End the benchmark on the thread that started it." }
    check(mHybridData.isValid) { "The benchmark window has ended." }
    val reading = try {
      finishNative()
    } finally {
      mHybridData.resetNative()
    }
    val hasReading = reading.error == 0
    val counted = hasReading && reading.runningNs > 0
    return Result(
      name = name,
      threadId = threadId,
      elapsedMs = reading.elapsedNs / 1e6,
      threadCpuMs = reading.cpuNs / 1e6,
      instructions = if (counted) reading.instructions else null,
      cycles = if (counted) reading.cycles else null,
      timeEnabledNs = if (hasReading) reading.enabledNs else null,
      timeRunningNs = if (hasReading) reading.runningNs else null,
      counterErrno = if (hasReading) null else reading.error
    )
  }

  /** Release an unfinished window without taking a reading. */
  @Synchronized
  override fun close() {
    mHybridData.resetNative()
  }

  data class Result(
    val name: String,
    val threadId: Int,
    val elapsedMs: Double,
    val threadCpuMs: Double,
    val instructions: Long?,
    val cycles: Long?,
    val timeEnabledNs: Long?,
    val timeRunningNs: Long?,
    val counterErrno: Int?
  ) {
    val countersAvailable: Boolean get() = instructions != null
  }

  private class Reading(
    val elapsedNs: Long,
    val cpuNs: Long,
    val error: Int,
    val enabledNs: Long,
    val runningNs: Long,
    val cycles: Long,
    val instructions: Long
  )

  companion object {
    init {
      val delegate = SystemDelegate()
      NativeLoader.initIfUninitialized(delegate)
      System.loadLibrary("callstackthreadbenchmark")
    }
  }

  private external fun initHybrid(): HybridData
  private external fun finishNative(): Reading
}
