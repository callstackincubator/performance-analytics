package com.callstack.performanceanalytics

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ProcessStartTest {
  private fun stat(name: String) =
    "26747 ($name) S 1187 1187 0 0 -1 1077952832 9001 0 12 0 41 9 0 0 10 -10 43 0 17995712 15032385536 51280 18446744073709551615\n"

  private fun startTicks(stat: String): Long? {
    val bytes = stat.toByteArray()
    return ProcessStart.startTicks(bytes.copyOf(1024), bytes.size)
  }

  private val second = 1_000_000_000L

  @Test
  fun readsTheStartTimeField() {
    assertEquals(17_995_712L, startTicks(stat("ack.regressione2e")))
  }

  @Test
  fun aProcessNameWithSpacesAndParenthesesDoesNotShiftTheField() {
    assertEquals(17_995_712L, startTicks(stat("my app) S (1 2")))
  }

  @Test
  fun anUnreadableStartTimeIsNull() {
    assertNull(startTicks(""))
    assertNull(startTicks("26747 (app)"))
    assertNull(startTicks("26747 (app) S 1 2 3"))
    assertNull(startTicks(stat("app").replace("17995712", "x")))
    assertNull(startTicks(stat("app").substringBefore("5712"))) // cut off inside the field
  }

  @Test
  fun convertsTicksSinceBootToTheNanoTimeClock() {
    // 1000 s since boot, 400 s of them asleep; the process started 0.25 s ago
    assertEquals(600 * second - second / 4, ProcessStart.toNanoTime(99_975L, 100.0, 600 * second, 1_000 * second))
    assertEquals(600 * second - second / 2, ProcessStart.toNanoTime(249_875L, 250.0, 600 * second, 1_000 * second))
  }

  @Test
  fun aColdStartRunsFromTheProcessStart() {
    val info = AnalyticsNativeSdk.resolveAppStartInfo(
      appStartNanos = 10 * second, earlyInitNanos = 11 * second, firstActivityCreatedNanos = 13 * second + second / 2
    )
    // 3.5 s after the process started, but 2.5 s after early initialization
    assertEquals(AppStartInfo(10 * second, AppStartType.COLD), info)
  }

  @Test
  fun aLateFirstActivityIsAWarmStart() {
    val info = AnalyticsNativeSdk.resolveAppStartInfo(
      appStartNanos = 10 * second, earlyInitNanos = 11 * second, firstActivityCreatedNanos = 15 * second
    )
    assertEquals(AppStartInfo(15 * second, AppStartType.WARM), info)
  }

  @Test
  fun anUnknownProcessStartOrActivityGivesNoStart() {
    assertNull(AnalyticsNativeSdk.resolveAppStartInfo(0L, second, 2 * second))
    assertNull(AnalyticsNativeSdk.resolveAppStartInfo(second, second, 0L))
  }
}
