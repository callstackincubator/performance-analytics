package com.callstack.performanceanalytics

import com.callstack.performanceanalytics.LabWindow.Post
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LabWindowTest {
  @Test
  fun slowHostDoesNotQueuePeriodicBatches() {
    val window = LabWindow()
    window.periodicFlush()
    assertEquals(Post.SAMPLES, window.takePost())
    repeat(1000) {
      window.periodicFlush()
      assertNull(window.takePost())
    }
    assertTrue(window.completePost())
    assertEquals(Post.PING, window.takePost())
    window.completePost()
    assertNull(window.takePost())
  }

  @Test
  fun reopeningDuringAPingSuppressesTheOldBurstAndDrain() {
    val window = LabWindow()
    window.open(0.0, 500.0)
    window.close()
    assertEquals(Post.SAMPLES, window.takePost())
    window.completePost()
    assertEquals(Post.PING, window.takePost())
    window.open(10.0, 500.0)
    assertFalse(window.completePost())
    window.periodicFlush()
    assertNull(window.takePost())
    assertFalse(window.expired(509.0))
    assertTrue(window.expired(510.0))
    window.close()
    assertEquals(Post.SAMPLES, window.takePost())
    window.completePost()
    repeat(5) {
      assertEquals(Post.PING, window.takePost())
      window.completePost()
    }
    assertEquals(Post.DRAIN, window.takePost())
    window.completePost()
    assertNull(window.takePost())
  }

  @Test
  fun closeWaitsForOutstandingPostAndCapsTheHold() {
    val window = LabWindow()
    window.periodicFlush()
    assertEquals(Post.SAMPLES, window.takePost())
    window.open(5.0, 90_000.0)
    assertTrue(window.expired(60_005.0))
    window.close()
    assertNull(window.takePost())
    assertFalse(window.completePost())
    assertEquals(Post.SAMPLES, window.takePost())
  }

  @Test
  fun hostCloseAfterExpiryUsesThePendingDrain() {
    val window = LabWindow()
    assertEquals(0.0, window.open(0.0, Double.NaN), 0.0)
    assertTrue(window.expired(0.0))
    window.close()
    assertEquals(Post.SAMPLES, window.takePost())
    window.close()
    assertTrue(window.completePost())
    assertEquals(Post.PING, window.takePost())
  }

  @Test
  fun retriesWaitForTheNextCloseAndPreserveTheOriginalBatch() {
    val window = LabWindow()
    window.close()
    assertEquals(Post.SAMPLES, window.takePost())
    assertEquals(100L, window.retryDelayMs("first"))
    assertNull(window.takePost())
    window.open(0.0, 1000.0)
    window.retryReady()
    assertNull(window.takePost())
    window.close()
    assertEquals(Post.RETRY, window.takePost())
    assertEquals("first", window.retryBody)
    window.completePost()
    assertNull(window.retryBody)
    assertEquals(Post.SAMPLES, window.takePost())
    window.completePost()
    assertEquals(Post.PING, window.takePost())
  }

  @Test
  fun exhaustedRetryFromPreviousWindowPreservesNewDrain() {
    val window = LabWindow()
    window.close()
    assertEquals(Post.SAMPLES, window.takePost())
    assertEquals(100L, window.retryDelayMs("old"))
    window.open(0.0, 1000.0)
    window.retryReady()
    window.close()
    assertEquals(Post.RETRY, window.takePost())
    assertEquals(200L, window.retryDelayMs("old"))
    window.retryReady()
    assertEquals(Post.RETRY, window.takePost())
    assertNull(window.retryDelayMs("old"))
    assertEquals(Post.SAMPLES, window.takePost())
    window.completePost()
    repeat(LabWindow.PINGS_PER_GROUP) {
      assertEquals(Post.PING, window.takePost())
      window.completePost()
    }
    assertEquals(Post.DRAIN, window.takePost())
    window.close() // A late close still belongs to the same window.
    assertTrue(window.completePost())
  }

  @Test
  fun retryExhaustionSuppressesDrainUntilANewWindow() {
    val window = LabWindow()
    window.open(0.0, 100.0)
    window.close()
    assertEquals(Post.SAMPLES, window.takePost())
    for (delay in listOf(100L, 200L)) {
      assertEquals(delay, window.retryDelayMs("batch"))
      window.retryReady()
      assertEquals(Post.RETRY, window.takePost())
    }
    assertNull(window.retryDelayMs("batch"))
    window.close()
    assertNull(window.takePost())
    // samples keep flowing between windows, but the failed window never acknowledges a drain
    repeat(2) {
      window.periodicFlush()
      assertEquals(Post.SAMPLES, window.takePost())
      assertTrue(window.completePost())
      assertEquals(Post.PING, window.takePost())
      assertTrue(window.completePost())
      assertNull(window.takePost())
      window.close()
      assertNull(window.takePost())
    }
    window.open(200.0, 100.0)
    window.periodicFlush()
    assertNull(window.takePost())
    window.close()
    assertEquals(Post.SAMPLES, window.takePost())
    assertEquals(100L, window.retryDelayMs("new"))
  }

  @Test
  fun controlPollReportsTheLimitsTheRetriesReallyHave() {
    val window = LabWindow()
    window.close()
    window.takePost()
    // what a batch goes through when every attempt takes the full 8 s (3 s connect + 5 s read)
    var total = 8_000L
    while (true) total += 8_000L + (window.retryDelayMs("batch") ?: break)
    assertEquals(total, LabWindow.deliveryMs(postTimeoutMs = 8_000L))
    assertEquals("/lab/control?reconnectMs=8000&deliveryMs=$total", LabSink.controlPath(null))
    assertEquals("/lab/control?reconnectMs=8000&deliveryMs=$total&ack=3", LabSink.controlPath(3))
  }

  @Test
  fun idleFlushResumesAfterDrain() {
    val window = LabWindow()
    window.open(0.0, 100.0)
    window.close()
    repeat(LabWindow.PINGS_PER_GROUP + 2) {
      checkNotNull(window.takePost())
      assertTrue(window.completePost())
    }
    assertNull(window.takePost())
    window.periodicFlush()
    assertEquals(Post.SAMPLES, window.takePost())
    assertTrue(window.completePost())
    assertEquals(Post.PING, window.takePost())
  }

  @Test
  fun protocolV2AlwaysSendsPairedCounters() {
    val sample = checkNotNull(LabMode.resolve(true)).sample(1, 0.0, { 12.0 }, { 42L })
    assertEquals(12.0, sample.getDouble("cpuMs"), 0.0)
    assertEquals(42L, sample.getLong("memBytes"))
  }
}
