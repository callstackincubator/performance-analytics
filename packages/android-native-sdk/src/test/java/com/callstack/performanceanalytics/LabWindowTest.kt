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
  fun disabledCollectorsAreNeverCalled() {
    fun config(names: List<String>?) = checkNotNull(LabMode.resolve(true, LabOverrides(null, names)))
    val cpu = config(listOf("cpu")).sample(1, 0.0, { 12.0 }, { error("memory read") })
    assertEquals(12.0, cpu.getDouble("cpuMs"), 0.0)
    assertFalse(cpu.has("memBytes"))
    val memory = config(listOf("memory")).sample(2, 0.0, { error("cpu read") }, { 42L })
    assertEquals(42L, memory.getLong("memBytes"))
    assertFalse(memory.has("cpuMs"))
    assertTrue(config(emptyList()).metrics.isEmpty())
    assertEquals(setOf(LabMetric.CPU, LabMetric.MEMORY), config(null).metrics)
  }
}
