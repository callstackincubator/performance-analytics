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
    assertTrue(window.deferControl(null))
    assertFalse(window.deferControl(7))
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
    repeat(2) {
      window.periodicFlush()
      assertEquals(Post.PING, window.takePost())
      assertTrue(window.completePost())
      assertNull(window.takePost())
    }
    window.requestHold(100.0)
    window.open(200.0, checkNotNull(window.takeHold()))
    window.periodicFlush()
    assertNull(window.takePost())
    window.close()
    assertEquals(Post.SAMPLES, window.takePost())
    assertEquals(100L, window.retryDelayMs("new"))
  }

  @Test
  fun idleFlushCanLearnAnotherHoldAfterDrain() {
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
  fun stickyHoldWaitsForTheDrainAndIsConsumedOnce() {
    val window = LabWindow()
    window.periodicFlush()
    assertEquals(Post.SAMPLES, window.takePost())
    window.completePost()
    assertEquals(Post.PING, window.takePost())
    window.completePost()
    window.requestHold(6000.0)
    assertEquals(6000.0, window.takeHold())
    window.open(0.0, 6000.0)
    window.close()
    assertEquals(Post.SAMPLES, window.takePost())
    window.completePost()
    repeat(5) {
      assertEquals(Post.PING, window.takePost())
      window.completePost()
      window.requestHold(3000.0)
      assertNull(window.takeHold())
    }
    assertEquals(Post.DRAIN, window.takePost())
    assertNull(window.takeHold())
    window.completePost()
    assertEquals(3000.0, window.takeHold())
    assertNull(window.takeHold())
    window.requestHold(100.0)
    window.open(0.0, 200.0)
    window.close()
    window.completePost()
    assertNull(window.takeHold())
  }

  @Test
  fun protocolV2AlwaysSendsPairedCounters() {
    for (names in listOf(null, listOf("cpu"), listOf("memory"), emptyList(), listOf("cpu", "memory"))) {
      val config = checkNotNull(LabMode.resolve(true, LabOverrides(null, names)))
      val sample = config.sample(1, 0.0, { 12.0 }, { 42L })
      assertEquals(12.0, sample.getDouble("cpuMs"), 0.0)
      assertEquals(42L, sample.getLong("memBytes"))
    }
  }
}
