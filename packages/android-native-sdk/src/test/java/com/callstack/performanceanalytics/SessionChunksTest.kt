package com.callstack.performanceanalytics

import com.margelo.analytics.nativecore.BackgroundTransport
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.util.UUID
import java.util.zip.GZIPInputStream

class SessionChunksTest {
  @get:Rule val folder = TemporaryFolder()

  private val device = JSONObject().put("appStartEpochMs", 100)
  private val metadata = JSONObject().put("appStartType", "cold")

  private fun sample(timestamp: Long): List<MetricSample> {
    val metrics = mapOf("cpuUsagePercent" to 3.5)
    val sample = MetricSample("cpu", timestamp, metrics)
    return listOf(sample)
  }

  @Test
  fun queuedSessionsLoseAndroidIdBeforeUpload() {
    val store = DataStore(folder.root)
    val file = folder.newFile()
    file.writeText("""{"device":{"deviceId":"android-id","osName":"android"},"samples":[]}""")
    val content = store.readPayload(file)!!
    val payload = JSONObject(content)
    val metadata = payload.getJSONObject("device")
    val containsId = metadata.has("deviceId")
    val os = metadata.getString("osName")
    assertFalse(containsId)
    assertEquals("android", os)
  }

  @Test
  fun checkpointSurvivesRestartWithoutReplayingSealedSamples() {
    val store = DataStore(folder.root)
    val sessionId = UUID.randomUUID().toString()
    val first = sample(101)
    store.addSamples(first)
    val active = store.flushCurrentSessionToDisk(sessionId, device, metadata)!!
    val movedWhileActive = store.promoteStaleCurrentSessions(sessionId)
    assertEquals(0, movedWhileActive)
    val sealed = store.flushCurrentSessionToDisk(sessionId, device, metadata, seal = true)!!
    assertEquals(active.name, sealed.name)
    val empty = store.flushCurrentSessionToDisk(sessionId, device, metadata, seal = true)
    assertNull(empty)

    val second = sample(102)
    store.addSamples(second)
    val next = store.flushCurrentSessionToDisk(sessionId, device, metadata)!!
    assertNotEquals(sealed.name, next.name)
    val restarted = DataStore(folder.root)
    val moved = restarted.promoteStaleCurrentSessions(null)
    assertEquals(1, moved)
    val timestamps = mutableListOf<Long>()
    val pending = restarted.pendingPayloadFiles()
    for (file in pending) {
      val text = file.readText()
      val chunk = JSONObject(text)
      val id = chunk.getString("chunkId")
      val session = chunk.getString("sessionId")
      val deviceInfo = chunk.getJSONObject("device")
      val start = deviceInfo.getLong("appStartEpochMs")
      val sessionMetadata = chunk.getJSONObject("sessionMetadata")
      val type = sessionMetadata.getString("appStartType")
      assertEquals("chunk-$id.json", file.name)
      assertEquals(sessionId, session)
      assertEquals(100L, start)
      assertEquals("cold", type)
      val samples = chunk.getJSONArray("samples")
      for (index in 0 until samples.length()) {
        val sample = samples.getJSONObject(index)
        timestamps += sample.getLong("timestamp")
      }
    }
    timestamps.sort()
    val expected = listOf(101L, 102L)
    assertEquals(expected, timestamps)
  }

  @Test
  fun retriesUseIdenticalPayloadUntilServerAcknowledgesChunk() {
    val store = DataStore(folder.root)
    val values = sample(101)
    store.addSamples(values)
    val file = store.flushCurrentSessionToDisk("session", device, metadata, seal = true)!!
    val original = file.readText()
    val payload = JSONObject(original)
    val chunkId = payload.getString("chunkId")
    val server = MockWebServer()
    val missing = MockResponse().setBody("""{"chunkId":"wrong"}""")
    val acknowledged = MockResponse().setBody("""{"chunkId":"$chunkId","duplicate":true}""")
    server.enqueue(missing)
    server.enqueue(acknowledged)
    server.start()
    try {
      val host = server.url("/project").toString()
      val rejected = BackgroundTransport.uploadPending(store, host, "key")
      assertFalse(rejected)
      val retained = file.exists()
      assertTrue(retained)
      val accepted = BackgroundTransport.uploadPending(store, host, "key")
      assertTrue(accepted)
      val pending = store.pendingPayloadFiles()
      assertEquals(0, pending.size)
      repeat(2) {
        val request = server.takeRequest()
        assertEquals("/project/api/v1/sessions/chunks", request.path)
        val input = request.body.inputStream()
        val decoded = GZIPInputStream(input)
        val text = decoded.bufferedReader().use { it.readText() }
        assertEquals(original, text)
      }
    } finally {
      server.shutdown()
    }
  }

  @Test
  fun withdrawalClearsPendingCheckpointsAndInMemorySamples() {
    val store = DataStore(folder.root)
    val first = sample(100)
    store.addSamples(first)
    store.flushCurrentSessionToDisk("session", device, seal = true)
    store.addSamples(first)
    store.flushCurrentSessionToDisk("session", device)
    val before = store.readStoredPayloadFilesForDebug()
    assertEquals(1, before.pending.size)
    assertEquals(1, before.current.size)
    store.discard()
    store.discard()
    val restarted = DataStore(folder.root)
    val after = restarted.readStoredPayloadFilesForDebug()
    assertEquals(0, after.pending.size)
    assertEquals(0, after.current.size)
    val stale = store.flushCurrentSessionToDisk("session", device)
    assertNull(stale)
  }
}
