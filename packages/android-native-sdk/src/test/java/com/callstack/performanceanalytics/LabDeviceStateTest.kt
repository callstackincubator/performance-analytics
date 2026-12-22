package com.callstack.performanceanalytics

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test

class LabDeviceStateTest {
  @Test
  fun thermalNamesFollowPowerManagerStatus() {
    assertEquals("none", LabDeviceState.thermalName(0))
    assertEquals("severe", LabDeviceState.thermalName(3))
    assertEquals("shutdown", LabDeviceState.thermalName(6))
    assertEquals("unknown", LabDeviceState.thermalName(-1))
    assertEquals("unknown", LabDeviceState.thermalName(7))
  }

  @Test
  fun thermalTrackerSeedsWithoutAnEventThenReportsRealChangesOnly() {
    val t = LabDeviceState.ThermalTracker(null)
    assertNull(t.change(0)) // first reading seeds
    assertNull(t.change(0)) // repeat
    assertEquals(mapOf("from" to "none", "to" to "moderate"), t.change(2))
    assertEquals(mapOf("from" to "moderate", "to" to "none"), t.change(0))
    assertEquals(0, t.current)
  }

  @Test
  fun batteryReadings() {
    assertEquals("charging", LabDeviceState.batteryStateName(2))
    assertEquals("unplugged", LabDeviceState.batteryStateName(3))
    assertEquals("unplugged", LabDeviceState.batteryStateName(4))
    assertEquals("full", LabDeviceState.batteryStateName(5))
    assertEquals("unknown", LabDeviceState.batteryStateName(1))
  }

  @Test
  fun batteryFractionIsSharedWithSessionSamples() {
    assertEquals(0.5, MetricsCollector.batteryFraction(50, 100)!!, 1e-9)
    assertEquals(1.0, MetricsCollector.batteryFraction(100, 100)!!, 1e-9)
    assertEquals(1.0, MetricsCollector.batteryFraction(120, 100)!!, 1e-9)
    assertEquals(0.0, MetricsCollector.batteryFraction(0, 100)!!, 1e-9)
    assertNull(MetricsCollector.batteryFraction(-1, 100))
    assertNull(MetricsCollector.batteryFraction(50, 0))
  }

  @Test
  fun brightnessIsAFractionOf255() {
    assertEquals(0.0, LabDeviceState.brightnessFraction(0), 1e-9)
    assertEquals(1.0, LabDeviceState.brightnessFraction(255), 1e-9)
    assertEquals(1.0, LabDeviceState.brightnessFraction(900), 1e-9)
  }

  @Test
  fun networkUsesTheIosWords() {
    assertEquals("none", LabDeviceState.networkName(online = false, wifi = true, cellular = false, wired = false))
    assertEquals("wifi", LabDeviceState.networkName(true, wifi = true, cellular = true, wired = false))
    assertEquals("cellular", LabDeviceState.networkName(true, false, true, false))
    assertEquals("wired", LabDeviceState.networkName(true, false, false, true))
    assertEquals("other", LabDeviceState.networkName(true, false, false, false))
  }

  @Test
  fun networkIsUnavailableWithoutThePermission() {
    var read = false
    assertNull(LabDeviceState.networkOrNull(false) { read = true; "wifi" })
    assertFalse(read) // never touches ConnectivityManager
    assertNull(LabDeviceState.networkOrNull(true) { throw SecurityException("no ACCESS_NETWORK_STATE") })
    assertEquals("wifi", LabDeviceState.networkOrNull(true) { "wifi" })
  }

  @Test
  fun wireLeavesOutUnknownReadings() {
    val snap = LabDeviceStateSnapshot(
      thermal = null, lowPower = false, batteryLevel = 0.8, batteryState = "charging", brightness = null,
      availMemBytes = 1_000L, physMemBytes = 4_000L, maxFps = 120, network = null, reduceMotion = false
    )
    val o = snap.wire(12.5, 7, "before")
    assertEquals(7, o.getInt("id"))
    assertEquals("before", o.getString("tag"))
    assertEquals("charging", o.getString("batteryState"))
    assertEquals(120, o.getInt("maxFps"))
    assertFalse(o.has("thermal"))
    assertFalse(o.has("brightness"))
    assertFalse(o.has("network"))
    assertFalse(o.getBoolean("lowPower"))
  }
}
