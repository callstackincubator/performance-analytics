package com.callstack.performanceanalytics

import android.content.pm.ApplicationInfo
import com.margelo.analytics.nativecore.BackgroundTransport
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class UploadHostTest {
  @Test
  fun onlyDebuggableAppsCanUploadOverHttp() {
    val debug = ApplicationInfo.FLAG_DEBUGGABLE
    val local = "http://localhost:3000"
    val invalid = listOf("https:missing", "https://user@host", "ftp://host", "https://host?q=x")
    for (host in invalid) {
      val allowed = BackgroundTransport.allowsHost(host, debug)
      assertFalse(allowed)
    }
    val releaseLocal = BackgroundTransport.allowsHost(local, 0)
    val debugLocal = BackgroundTransport.allowsHost(local, debug)
    val releaseRemote = BackgroundTransport.allowsHost("https://example.com/instance", 0)
    assertFalse(releaseLocal)
    assertTrue(debugLocal)
    assertTrue(releaseRemote)
  }
}
