package com.example.performanceanalyticsexample

import android.app.Activity
import android.app.Instrumentation
import android.content.pm.ApplicationInfo
import android.os.Bundle
import android.os.Process
import android.os.SystemClock
import android.util.Base64
import com.callstack.performanceanalytics.ThreadBenchmark
import com.margelo.nitroui.runtime.JSRuntime
import org.json.JSONObject
import java.security.MessageDigest
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import java.util.concurrent.FutureTask

/** am instrument -w -e workerBlocks 32 ... returns one JSON record. */
class BenchmarkInstrumentation : Instrumentation() {
  private val block = ByteArray(256 * 1024)
  private var workerBlocks = 32

  override fun onCreate(arguments: Bundle?) {
    super.onCreate(arguments)
    val requested = arguments?.getString("workerBlocks")
    if (requested != null) workerBlocks = requested.toInt()
    require(workerBlocks > 0)
    start()
  }

  override fun onStart() {
    val output = Bundle()
    try {
      val flags = targetContext.applicationInfo.flags
      check(flags and ApplicationInfo.FLAG_DEBUGGABLE == 0)
      val report = measure()
      val json = report.toString()
      output.putString("benchmark", json)
      finish(Activity.RESULT_OK, output)
    } catch (error: Throwable) {
      val trace = error.stackTraceToString()
      output.putString("error", trace)
      finish(Activity.RESULT_CANCELED, output)
    }
  }

  private fun measure(): JSONObject {
    val worker = Executors.newSingleThreadExecutor()
    try {
      val mainTid = onMain { Process.myTid() }
      val readTid = Callable { Process.myTid() }
      val workerIdentity = worker.submit(readTid)
      val workerTid = workerIdentity.get()
      val pid = Process.myPid()
      check(mainTid == pid && workerTid != mainTid)
      val probe = onMain { ThreadBenchmark("owner-check") }
      val rejectEnd = Callable {
        val attempt = runCatching { probe.end() }
        val error = attempt.exceptionOrNull()
        check(error is IllegalStateException)
      }
      val wrongThread = worker.submit(rejectEnd)
      wrongThread.get()
      onMain { probe.end() }
      onMain(rejectEnd)

      val hermes = onMain { measureHermes() }
      val hermesTid = hermes.getInt("threadId")
      check(hermesTid == mainTid)

      val hashOnWorker = Callable { workload("worker", workerBlocks) }
      val start = SystemClock.elapsedRealtimeNanos()
      val future = worker.submit(hashOnWorker)
      val main = onMain { workload("main", 32) }
      val background = future.get()
      val elapsedNs = SystemClock.elapsedRealtimeNanos() - start
      val measuredMainTid = main.getInt("threadId")
      val measuredWorkerTid = background.getInt("threadId")
      check(measuredMainTid == mainTid && measuredWorkerTid == workerTid)
      return JSONObject()
        .put("actionElapsedMs", elapsedNs / 1e6)
        .put("hermes", hermes)
        .put("main", main)
        .put("worker", background)
    } finally {
      worker.shutdown()
    }
  }

  private fun measureHermes(): JSONObject {
    val fixture = targetContext.cacheDir.resolve("performance-analytics-benchmark.hbc")
    context.assets.open("benchmark.hbc").use { input ->
      fixture.outputStream().use { output -> input.copyTo(output) }
    }
    val runtime = JSRuntime(targetContext)
    return runtime.use {
      val result = it.evaluateFile(fixture.absolutePath)
      JSONObject(result)
    }
  }

  private fun digestBlocks(digest: MessageDigest, blocks: Int): ByteArray {
    repeat(blocks) { digest.update(block) }
    return digest.digest()
  }

  private fun workload(name: String, blocks: Int): JSONObject {
    val digest = MessageDigest.getInstance("SHA-256")
    digestBlocks(digest, 1)
    val window = ThreadBenchmark(name)
    val hash = digestBlocks(digest, blocks)
    val result = window.end()
    val checksum = Base64.encodeToString(hash, Base64.NO_WRAP)
    return JSONObject()
      .put("name", result.name)
      .put("blocks", blocks)
      .put("checksum", checksum)
      .put("threadId", result.threadId)
      .put("elapsedMs", result.elapsedMs)
      .put("threadCpuMs", result.threadCpuMs)
      .put("countersAvailable", result.countersAvailable)
      .put("instructions", result.instructions)
      .put("cycles", result.cycles)
      .put("timeEnabledNs", result.timeEnabledNs)
      .put("timeRunningNs", result.timeRunningNs)
      .put("counterErrno", result.counterErrno)
  }

  private fun <T> onMain(block: Callable<T>): T {
    val task = FutureTask(block)
    runOnMainSync(task)
    return task.get()
  }
}
