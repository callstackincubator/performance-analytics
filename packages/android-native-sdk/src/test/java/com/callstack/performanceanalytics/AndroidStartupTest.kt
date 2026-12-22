package com.callstack.performanceanalytics

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

class AndroidStartupTest {
  @Test
  fun reportsTheMostSpecificOptimizationOfTheLoadedApk() {
    val full = AndroidStartup.compilationMode(fullyCompiled = true, optimized = true, verified = true)
    val profile = AndroidStartup.compilationMode(fullyCompiled = false, optimized = true, verified = true)
    val verified = AndroidStartup.compilationMode(fullyCompiled = false, optimized = false, verified = true)
    val unverified = AndroidStartup.compilationMode(fullyCompiled = false, optimized = false, verified = false)
    assertEquals("speed", full)
    assertEquals("speed-profile", profile)
    assertEquals("verify", verified)
    assertEquals("unverified", unverified)
  }

  @Test
  fun ageUsesWholeHoursAtLaunchAndPreservesRuntimeMetadata() {
    val runtime = mapOf("reactNativeVersion" to "0.89")
    val installed = 1_700_000_000_000L
    val hour = 3_600_000L
    val fresh = AndroidStartup.metadata(runtime, installed, installed + hour - 1)
    val freshAge = fresh.getLong("appInstallAgeHours")
    val version = fresh.getString("reactNativeVersion")
    val hasMode = fresh.has("artCompilationMode")
    assertFalse(hasMode)
    assertEquals(0L, freshAge)
    assertEquals("0.89", version)

    val later = AndroidStartup.metadata(runtime, installed, installed + 720 * hour)
    val laterAge = later.getLong("appInstallAgeHours")
    assertEquals(720L, laterAge)
  }

  @Test
  fun missingOrInconsistentTimestampsDoNotLookLikeNewInstalls() {
    val runtime = emptyMap<String, Any>()
    for (installed in listOf(0L, 101L)) {
      val metadata = AndroidStartup.metadata(runtime, installed, appStartEpochMs = 100L)
      val hasAge = metadata.has("appInstallAgeHours")
      assertFalse(hasAge)
    }
  }
}
