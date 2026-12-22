package com.callstack.performanceanalytics

import android.content.ContextWrapper
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

/** The real sink against a host on loopback. The timer interval is longer than a test, so only the commands take samples. */
class LabSinkTest {
  private val host = LabHost()

  @After
  fun stopHost() = host.stop()

  private fun startSink() =
    LabSink(LabModeConfig(host.url, sampleIntervalMs = 60_000), ContextWrapper(null)).also { it.start() }

  @Test
  fun closeSamplesBeforeAnyNetworkWork() {
    startSink()
    host.command(1, """{"id":1,"cmd":"open","maxMs":15000}""")
    val closedAt = LabSink.nowMs()
    val batches = host.close(2)

    val last = batches.flatMap { it.objects("samples") }.map { it.getDouble("tm") }.first { it >= closedAt }
    val firstRequest = host.requestTimes.first { it >= closedAt }
    assertTrue("sample at $last, first request at $firstRequest", last < firstRequest)
  }

  @Test
  fun eventsTheBufferDroppedAreReported() {
    val sink = startSink()
    host.command(1, """{"id":1,"cmd":"open","maxMs":15000}""")
    val route = LabSink.nowMs()
    sink.recordEvent("app.navigation.route-change", "mark", route)
    for (i in 1..2000) sink.recordEvent("event-$i", "mark", route + i)
    val lost = host.close(2).firstNotNullOf { it.optJSONObject("lostEvents") }

    assertTrue(lost.getInt("count") >= 1)
    assertEquals(route, lost.getDouble("from"), 0.001)
  }

  /** No window, as in an app start: no missing drain gives this loss away. */
  @Test
  fun eventsOfAnUploadThatFailedForGoodAreReported() {
    host.failedPosts = 3
    val sink = startSink()
    val mark = LabSink.nowMs()
    sink.recordEvent("app.fcp", "native", mark)
    host.command(1, """{"id":1,"cmd":"close"}""")
    host.await { host.failedPosts == 0 }
    host.command(2, """{"id":2,"cmd":"open","maxMs":15000}""")
    val batches = host.close(3)

    val lost = batches.firstNotNullOf { it.optJSONObject("lostEvents") }
    assertEquals(mark, lost.getDouble("from"), 0.001)
    assertFalse(batches.flatMap { it.objects("events") }.any { it.getString("name") == "app.fcp" })
  }
}

private fun JSONObject.objects(key: String): List<JSONObject> {
  val array = optJSONArray(key) ?: JSONArray()
  return List(array.length()) { array.getJSONObject(it) }
}

/** The `/lab` endpoints the sink talks to. Answers everything at once but `/lab/control`, which waits for [command]. */
private class LabHost {
  private val commands = LinkedBlockingQueue<MockResponse>()
  private val batches = CopyOnWriteArrayList<JSONObject>()

  /** When each request arrived, on the clock of the samples: host and sink share the process. */
  val requestTimes = CopyOnWriteArrayList<Double>()

  @Volatile private var acked = 0

  /** How many more uploads to refuse. Only the one thread that serves uploads changes it once the sink runs. */
  @Volatile var failedPosts = 0

  private val server = MockWebServer().apply {
    dispatcher = object : Dispatcher() {
      override fun dispatch(request: RecordedRequest): MockResponse = answer(request)
    }
    start()
  }

  val url = server.url("/").toString().removeSuffix("/")

  private fun answer(request: RecordedRequest): MockResponse {
    requestTimes.add(LabSink.nowMs())
    val target = checkNotNull(request.requestUrl)
    return when (target.encodedPath) {
      "/lab/control" -> {
        target.queryParameter("ack")?.let { acked = it.toInt() }
        commands.take()
      }
      "/lab/ping" -> MockResponse().setBody("""{"th":1}""")
      else -> {
        if (failedPosts > 0) {
          failedPosts -= 1
          MockResponse().setResponseCode(503)
        } else {
          batches.add(JSONObject(request.body.readUtf8()))
          MockResponse().setResponseCode(204)
        }
      }
    }
  }

  /** Answers the pending poll, then waits for the poll that acknowledges the command. */
  fun command(id: Int, json: String) {
    commands.put(MockResponse().setBody(json))
    await { acked == id }
  }

  /** Closes the window and returns every batch up to the drain. */
  fun close(id: Int): List<JSONObject> {
    command(id, """{"id":$id,"cmd":"close"}""")
    await { batches.any { it.optInt("drain") == id } }
    return batches
  }

  fun await(done: () -> Boolean) {
    val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(10)
    while (!done()) {
      check(System.nanoTime() < deadline) { "timed out" }
      Thread.sleep(2)
    }
  }

  /** Answers the waiting poll with a 404, after which the sink polls no more. */
  fun stop() {
    commands.put(MockResponse().setResponseCode(404))
    server.shutdown()
  }
}
