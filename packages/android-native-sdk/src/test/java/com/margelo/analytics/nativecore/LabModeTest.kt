package com.margelo.analytics.nativecore

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class LabModeTest {
  @Test
  fun offWithoutTheBuildFlag() {
    assertNull(LabMode.resolve(compiledIn = false))
    assertNull(LabMode.resolve(compiledIn = false, overrides = LabOverrides(250.0)))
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
  fun cpuTicksSumUserSystemAndChildren() {
    // pid (comm) state ppid pgrp session tty tpgid flags minflt cminflt majflt cmajflt utime stime cutime cstime ...
    val stat = "123 (my (app)) S 1 1 0 0 -1 4194560 10 0 0 0 700 300 20 10 20 0 42 0 1 2 3"
    assertEquals(1030L, LabProc.cpuTicks(stat))
    assertNull(LabProc.cpuTicks(""))
    assertNull(LabProc.cpuTicks("123 (x) S 1"))
  }
}
