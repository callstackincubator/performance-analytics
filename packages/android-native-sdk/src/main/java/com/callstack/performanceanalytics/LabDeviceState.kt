package com.callstack.performanceanalytics

import android.app.ActivityManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.hardware.display.DisplayManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.BatteryManager
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import android.view.Display
import org.json.JSONObject

/**
 * Device-environment snapshot of lab mode (mirrors the iOS `LabDeviceState`). Collected only on request (the `snapshot` control
 * command), never inside a measurement window; the wire form rides the sample batches as `states`. Readings the device cannot
 * give are left out of the wire object, never sent as sentinels.
 *
 * `thermal` is `PowerManager.THERMAL_STATUS_*` (0 none, 1 light, 2 moderate, 3 severe, 4 critical, 5 emergency, 6 shutdown), API 29+.
 * Memory is system-wide here (`ActivityManager.MemoryInfo`); iOS reports what the app may still allocate.
 */
internal data class LabDeviceStateSnapshot(
  val thermal: Int?,
  val lowPower: Boolean?,
  /** 0..1 */
  val batteryLevel: Double?,
  /** unplugged, charging, full or unknown (the iOS words). */
  val batteryState: String,
  /** 0..1, the system brightness setting. */
  val brightness: Double?,
  val availMemBytes: Long?,
  val physMemBytes: Long?,
  val maxFps: Int?,
  /** wifi, cellular, wired, other or none; null when unreadable. */
  val network: String?,
  /** Animator duration scale is 0 (the Android counterpart of iOS Reduce Motion). */
  val reduceMotion: Boolean?
) {
  fun wire(tm: Double, id: Int, tag: String): JSONObject {
    val o = JSONObject().put("tm", tm).put("id", id).put("tag", tag).put("batteryState", batteryState)
    thermal?.let { o.put("thermal", it) }
    lowPower?.let { o.put("lowPower", it) }
    batteryLevel?.let { o.put("batteryLevel", it) }
    brightness?.let { o.put("brightness", it) }
    availMemBytes?.let { o.put("availMemBytes", it) }
    physMemBytes?.let { o.put("physMemBytes", it) }
    maxFps?.let { o.put("maxFps", it) }
    network?.let { o.put("network", it) }
    reduceMotion?.let { o.put("reduceMotion", it) }
    return o
  }
}

/** Pure helpers (no Android types) so they are unit-testable. */
internal object LabDeviceState {
  const val THERMAL_EVENT = "app.thermal"
  private val THERMAL_NAMES = listOf("none", "light", "moderate", "severe", "critical", "emergency", "shutdown")

  fun thermalName(raw: Int): String = THERMAL_NAMES.getOrElse(raw) { "unknown" }

  /** `BatteryManager.BATTERY_STATUS_*`: 2 charging, 3 discharging, 4 not charging, 5 full; anything else unknown. */
  fun batteryStateName(status: Int): String = when (status) {
    2 -> "charging"
    3, 4 -> "unplugged"
    5 -> "full"
    else -> "unknown"
  }

  /** Level as 0..1, null when the battery reports none (level < 0 or scale <= 0). */
  fun batteryFraction(level: Int, scale: Int): Double? = if (level < 0 || scale <= 0) null else level.toDouble() / scale

  /** `Settings.System.SCREEN_BRIGHTNESS` (0..255) as 0..1. */
  fun brightnessFraction(raw: Int): Double = (raw.coerceIn(0, 255)) / 255.0

  /** The network path as the iOS words; `online` is whether the active network is validated/connected. */
  fun networkName(online: Boolean, wifi: Boolean, cellular: Boolean, wired: Boolean): String = when {
    !online -> "none"
    wifi -> "wifi"
    cellular -> "cellular"
    wired -> "wired"
    else -> "other"
  }

  /**
   * Remembers the last thermal status; [change] returns the `from`/`to` names of a real change (the `app.thermal` event detail),
   * or null for the first reading and for repeats.
   */
  class ThermalTracker(initial: Int?) {
    var current: Int? = initial
      private set

    fun change(now: Int): Map<String, String>? {
      val before = current
      current = now
      if (before == null || before == now) return null
      return mapOf("from" to thermalName(before), "to" to thermalName(now))
    }
  }

  /** Reads the device. Every reading is independent: one that throws or is unsupported is simply absent. */
  fun collect(context: Context): LabDeviceStateSnapshot {
    val power = context.getSystemService(Context.POWER_SERVICE) as? PowerManager
    val battery = try { context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED)) } catch (_: Throwable) { null }
    val mem = memory(context)
    return LabDeviceStateSnapshot(
      thermal = currentThermal(context),
      lowPower = guard { power?.isPowerSaveMode },
      batteryLevel = battery?.let { batteryFraction(it.getIntExtra(BatteryManager.EXTRA_LEVEL, -1), it.getIntExtra(BatteryManager.EXTRA_SCALE, -1)) },
      batteryState = batteryStateName(battery?.getIntExtra(BatteryManager.EXTRA_STATUS, -1) ?: -1),
      brightness = guard { brightnessFraction(Settings.System.getInt(context.contentResolver, Settings.System.SCREEN_BRIGHTNESS)) },
      availMemBytes = mem?.availMem,
      physMemBytes = mem?.totalMem,
      maxFps = guard { maxRefreshRate(context) },
      network = guard { network(context) },
      reduceMotion = guard { Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f }
    )
  }

  /** `PowerManager.getCurrentThermalStatus()`; null below API 29 or when unreadable. */
  fun currentThermal(context: Context): Int? {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return null
    return guard { (context.getSystemService(Context.POWER_SERVICE) as? PowerManager)?.currentThermalStatus }
  }

  private fun memory(context: Context): ActivityManager.MemoryInfo? = guard {
    val info = ActivityManager.MemoryInfo()
    (context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager).getMemoryInfo(info)
    info
  }

  private fun maxRefreshRate(context: Context): Int? {
    val display = (context.getSystemService(Context.DISPLAY_SERVICE) as DisplayManager).getDisplay(Display.DEFAULT_DISPLAY) ?: return null
    val best = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) display.supportedModes.maxOfOrNull { it.refreshRate } else null
    return Math.round(best ?: display.refreshRate)
  }

  /**
   * ACCESS_NETWORK_STATE is merged only into lab builds (perf.init.gradle), so a build without it must not read the network at all.
   * [read] runs only with the permission and a SecurityException (revoked or missing) is reported as unavailable (null, left off the wire).
   */
  fun networkOrNull(hasPermission: Boolean, read: () -> String?): String? {
    if (!hasPermission) return null
    return try { read() } catch (_: SecurityException) { null }
  }

  private fun network(context: Context): String? = networkOrNull(
    context.checkSelfPermission(android.Manifest.permission.ACCESS_NETWORK_STATE) == PackageManager.PERMISSION_GRANTED
  ) { readNetwork(context) }

  private fun readNetwork(context: Context): String? {
    val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return null
    val caps = cm.getNetworkCapabilities(cm.activeNetwork ?: return networkName(false, false, false, false)) ?: return networkName(false, false, false, false)
    return networkName(
      online = caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET),
      wifi = caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI),
      cellular = caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR),
      wired = caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)
    )
  }

  private inline fun <T> guard(block: () -> T?): T? = try { block() } catch (_: Throwable) { null }
}
