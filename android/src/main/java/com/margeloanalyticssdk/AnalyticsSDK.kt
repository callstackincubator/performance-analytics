package com.margeloanalyticssdk

import android.content.Context
import org.json.JSONObject
import java.lang.ref.WeakReference
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit

object AnalyticsSDK {
  private const val DEFAULT_SAMPLE_INTERVAL_MS = 10_000L
  private const val MIN_SAMPLE_INTERVAL_MS = 1_000L

  private val lock = Any()
  private var appContextRef: WeakReference<Context>? = null
  private var dataStore: DataStore? = null
  private var scheduler: ScheduledExecutorService? = null

  private var appStartNanos: Long = 0L
  private var apiToken: String? = null
  private var sampleIntervalMs: Long = DEFAULT_SAMPLE_INTERVAL_MS
  private var enableBackgroundSampling: Boolean = false
  private var inForeground: Boolean = false

  private var sessionId: String? = null
  private var deviceInfo: JSONObject? = null

  fun onEarlyInit(context: Context, appStartNanos: Long) {
    synchronized(lock) {
      val appContext = context.applicationContext
      appContextRef = WeakReference(appContext)
      this.appStartNanos = appStartNanos
      if (dataStore == null) {
        dataStore = DataStore(appContext.filesDir)
      }
      if (sessionId == null) {
        sessionId = UUID.randomUUID().toString()
      }
      dataStore?.promoteStaleCurrentSessions(sessionId)
    }
  }

  fun setup(
    context: Context,
    apiToken: String,
    sampleIntervalMs: Long,
    enableBackgroundSampling: Boolean
  ) {
    synchronized(lock) {
      val appContext = context.applicationContext
      appContextRef = WeakReference(appContext)
      this.apiToken = apiToken
      this.sampleIntervalMs = sampleIntervalMs.coerceAtLeast(MIN_SAMPLE_INTERVAL_MS)
      this.enableBackgroundSampling = enableBackgroundSampling
      if (dataStore == null) {
        dataStore = DataStore(appContext.filesDir)
      }
      if (sessionId == null) {
        sessionId = UUID.randomUUID().toString()
      }
      dataStore?.promoteStaleCurrentSessions(sessionId)

      if (inForeground) {
        ensureSessionLocked()
        startSamplingLocked()
      }
    }
  }

  fun onAppForeground() {
    synchronized(lock) {
      inForeground = true
      if (!apiToken.isNullOrBlank()) {
        ensureSessionLocked()
        startSamplingLocked()
      }
    }
  }

  fun onAppBackground() {
    synchronized(lock) {
      inForeground = false
      if (!enableBackgroundSampling) {
        stopSamplingLocked()
      }
      flushToDiskLocked()
      appContextRef?.get()?.let { BackgroundTransport.schedule(it) }
    }
  }

  fun flushNow(context: Context? = null) {
    synchronized(lock) {
      context?.applicationContext?.let { appContextRef = WeakReference(it) }
      if (context != null && dataStore == null) {
        dataStore = DataStore(context.applicationContext.filesDir)
      }
      if (!apiToken.isNullOrBlank()) {
        ensureSessionLocked()
        collectAndBufferSampleLocked()
        flushToDiskLocked()
      }
    }
    uploadPending(context ?: appContextRef?.get())
  }

  fun uploadPending(context: Context?): Boolean {
    val localStore = synchronized(lock) {
      if (dataStore == null && context != null) {
        dataStore = DataStore(context.applicationContext.filesDir)
      }
      dataStore
    } ?: return false

    return BackgroundTransport.uploadPending(localStore, apiToken)
  }

  private fun ensureSessionLocked() {
    if (sessionId == null) {
      sessionId = UUID.randomUUID().toString()
    }

    if (deviceInfo != null) {
      return
    }

    val currentContext = appContextRef?.get() ?: return
    deviceInfo = DeviceInfo.collect(currentContext).apply {
      put("appStartNanos", appStartNanos)
    }
  }

  private fun startSamplingLocked() {
    if (scheduler != null) {
      return
    }

    scheduler = Executors.newSingleThreadScheduledExecutor { runnable ->
      Thread(runnable, "MargeloAnalyticsSampler")
    }.also { executor ->
      executor.scheduleWithFixedDelay(
        { synchronized(lock) { collectAndBufferSampleLocked() } },
        0L,
        sampleIntervalMs,
        TimeUnit.MILLISECONDS
      )
    }
  }

  private fun stopSamplingLocked() {
    scheduler?.shutdownNow()
    scheduler = null
  }

  private fun collectAndBufferSampleLocked() {
    val currentContext = appContextRef?.get() ?: return
    val currentDataStore = dataStore ?: return
    val timestamp = System.currentTimeMillis()

    currentDataStore.addSamples(
      listOf(
        MetricSample("memory", timestamp, MetricsCollector.collectMemory(currentContext)),
        MetricSample("cpu", timestamp, MetricsCollector.collectCpu())
      )
    )
  }

  private fun flushToDiskLocked() {
    val currentSessionId = sessionId ?: return
    val currentDeviceInfo = deviceInfo ?: return
    val currentDataStore = dataStore ?: return
    currentDataStore.flushCurrentSessionToDisk(currentSessionId, currentDeviceInfo)
  }
}
