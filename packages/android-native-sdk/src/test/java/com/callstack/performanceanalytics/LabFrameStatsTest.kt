package com.callstack.performanceanalytics

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class LabFrameStatsTest {
  private val ms = 1_000_000L

  @Test
  fun emptyUntilAFrameIsRecorded() {
    assertNull(LabFrameStats().takeDetail())
  }

  @Test
  fun countsLateFramesAndSumsOverrun() {
    val s = LabFrameStats()
    s.record(10 * ms, 16 * ms) // on time
    s.record(20 * ms, 16 * ms) // 4 ms late
    s.record(50 * ms, 16 * ms) // 34 ms late
    val d = s.takeDetail()!!
    assertEquals("3", d["frames"])
    assertEquals("2", d["late"])
    assertEquals("38.000", d["hitchMs"])
    assertEquals("38.000", d["overrunMs"])
    assertEquals("34.000", d["worstOverrunMs"])
  }

  @Test
  fun takeDetailResets() {
    val s = LabFrameStats()
    s.record(30 * ms, 16 * ms)
    s.takeDetail()
    assertNull(s.takeDetail())
    s.record(10 * ms, 16 * ms)
    assertEquals("0", s.takeDetail()!!["late"])
  }

  @Test
  fun lostReportsAreSentEvenWithoutAFrameAndReset() {
    val s = LabFrameStats()
    s.recordLost(0)
    assertNull(s.takeDetail())
    s.recordLost(3)
    s.recordLost(7)
    val d = s.takeDetail()!!
    assertEquals("10", d["lost"])
    assertEquals("0", d["frames"])
    assertNull(s.takeDetail())
  }

  @Test
  fun framesWithoutADeadlineOrWithANegativeDurationAreIgnored() {
    val s = LabFrameStats()
    s.record(10 * ms, 0)
    s.record(-1, 16 * ms)
    assertNull(s.takeDetail())
  }

  @Test
  fun exactlyOnTheDeadlineIsNotLate() {
    val s = LabFrameStats()
    s.record(16 * ms, 16 * ms)
    assertEquals("0", s.takeDetail()!!["late"])
  }
}
