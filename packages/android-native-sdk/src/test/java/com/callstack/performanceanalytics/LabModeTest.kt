package com.callstack.performanceanalytics

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LabModeTest {
  @Test
  fun offWithoutTheBuildFlag() {
    assertNull(LabMode.resolve(compiledIn = false))
    assertNull(LabMode.resolve(compiledIn = false, overrides = LabOverrides(250.0)))
  }

  private val labApp = "com.callstack.performanceanalytics.labapp"

  @Test
  fun buildFlagIsReadableWithoutSetup() {
    assertTrue(LabMode.compiledIn(labApp, applicationClassName = null))
    assertTrue(LabMode.compiledIn("com.other.id", applicationClassName = "$labApp.MainApplication"))
  }

  @Test
  fun appsWithoutTheFlagOrABuildConfigAreNotLabBuilds() {
    assertFalse(LabMode.compiledIn("com.callstack.performanceanalytics", applicationClassName = null)) // a BuildConfig without the field
    assertFalse(LabMode.compiledIn("com.no.such.app", applicationClassName = null))
    assertFalse(LabMode.compiledIn("com.no.such.app", applicationClassName = "MainApplication"))
  }

  @Test
  fun labDefaultsTo100msAndClampsOverrides() {
    assertEquals(100L, LabMode.resolve(compiledIn = true)!!.sampleIntervalMs)
    assertEquals(100L, LabMode.resolve(compiledIn = true, overrides = LabOverrides(10.0))!!.sampleIntervalMs)
    assertEquals(250L, LabMode.resolve(compiledIn = true, overrides = LabOverrides(250.0))!!.sampleIntervalMs)
    assertEquals(100L, LabMode.resolve(compiledIn = true, overrides = LabOverrides(Double.NaN))!!.sampleIntervalMs)
    assertEquals("http://127.0.0.1:38917", LabMode.resolve(compiledIn = true)!!.host)
  }

  @Test
  fun setupClampIs1sNormallyAnd100msInLab() {
    val lab = LabMode.resolve(compiledIn = true)
    assertNotNull(lab)
    assertEquals(1_000L, LabMode.clampSampleInterval(50L, null))
    assertEquals(10_000L, LabMode.clampSampleInterval(10_000L, null))
    assertEquals(100L, LabMode.clampSampleInterval(50L, lab))
    assertEquals(500L, LabMode.clampSampleInterval(500L, lab))
  }

  private val status = "Name:\tapp\nVmRSS:\t  300000 kB\nRssAnon:\t  200000 kB\nRssFile:\t  90000 kB\nVmSwap:\t   1000 kB\nThreads:\t42\n"

  @Test
  fun memoryIsRssAnonPlusVmSwapInBytes() {
    assertEquals(200_000L, LabProc.statusKb(status, "RssAnon"))
    assertEquals(201_000L * 1024L, LabProc.memoryBytes(status))
  }

  @Test
  fun missingVmSwapCountsAsZeroAndMissingRssAnonIsNull() {
    assertEquals(200_000L * 1024L, LabProc.memoryBytes("RssAnon:\t200000 kB\n"))
    assertNull(LabProc.memoryBytes("VmRSS:\t1 kB\nVmSwap:\t5 kB\n"))
    assertNull(LabProc.statusKb("RssAnonX:\t1 kB\n", "RssAnon"))
  }

  @Test
  fun keptOpenReaderSeesRewrittenContentAndMissingFilesAreNull() {
    val file = java.io.File.createTempFile("labproc", ".txt")
    try {
      file.writeText("RssAnon:\t100 kB\n")
      val reader = LabProc.Reader(file.path)
      assertEquals(100L * 1024L, LabProc.memoryBytes(reader.read()!!))
      file.writeText("RssAnon:\t200 kB\nVmSwap:\t5 kB\n")
      assertEquals(205L * 1024L, LabProc.memoryBytes(reader.read()!!))
      reader.close()
      assertEquals(205L * 1024L, LabProc.memoryBytes(reader.read()!!)) // reopens
      reader.close()
    } finally {
      file.delete()
    }
    assertNull(LabProc.Reader("/nonexistent/labproc").read())
  }
}
