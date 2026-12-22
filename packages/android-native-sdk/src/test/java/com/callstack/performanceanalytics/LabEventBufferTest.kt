package com.callstack.performanceanalytics

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

class LabEventBufferTest {
  private fun event(name: String, tm: Double) = LabSink.eventJson(name, "mark", tm, null, null, null)

  private fun LabEventBuffer.batch() = JSONObject().also { moveTo(it) }

  private fun names(batch: JSONObject): List<String> {
    val events = batch.getJSONArray("events")
    return List(events.length()) { events.getJSONObject(it).getString("name") }
  }

  @Test
  fun nothingIsLostUpToTheCapacity() {
    val b = LabEventBuffer(2)
    b.add(event("a", 1.0))
    b.add(event("b", 2.0))
    val batch = b.batch()
    assertEquals(listOf("a", "b"), names(batch))
    assertFalse(batch.has("lostEvents"))
  }

  @Test
  fun overflowDropsTheOldestAndReportsThemOnce() {
    val b = LabEventBuffer(2)
    b.add(event("route", 10.0))
    b.add(event("late to arrive", 5.0))
    b.add(event("c", 11.0))
    b.add(event("d", 12.0))
    val batch = b.batch()
    assertEquals(listOf("c", "d"), names(batch))
    val lost = batch.getJSONObject("lostEvents")
    assertEquals(2, lost.getInt("count"))
    assertEquals(5.0, lost.getDouble("from"), 0.0)
    assertEquals(10.0, lost.getDouble("to"), 0.0)

    b.add(event("e", 13.0))
    val next = b.batch()
    assertEquals(listOf("e"), names(next))
    assertFalse(next.has("lostEvents"))
  }

  @Test
  fun aBatchThatWasGivenUpIsReportedWithTheNextOne() {
    val b = LabEventBuffer(2)
    for (tm in 1..3) b.add(event("e$tm", tm.toDouble()))
    b.batch()
    b.add(event("later", 9.0))
    b.batchLost()
    b.batchLost() // counted once
    val batch = b.batch()
    assertEquals(listOf("later"), names(batch))
    val lost = batch.getJSONObject("lostEvents")
    assertEquals(3, lost.getInt("count"))
    assertEquals(1.0, lost.getDouble("from"), 0.0)
    assertEquals(3.0, lost.getDouble("to"), 0.0)
    assertFalse(b.batch().has("lostEvents"))
  }

  @Test
  fun anEmptyBufferAddsNothingToTheBatch() {
    assertEquals(0, LabEventBuffer(2).batch().length())
  }
}
