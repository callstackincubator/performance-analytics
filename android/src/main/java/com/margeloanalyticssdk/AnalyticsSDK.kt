package com.margeloanalyticssdk

import android.content.Context
import org.json.JSONObject
import java.lang.ref.WeakReference
import java.util.UUID
import java.util.concurrent.Executor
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
  private val flushCallbackExecutor: Executor = Executors.newSingleThreadExecutor { runnable ->
    Thread(runnable, "MargeloAnalyticsFlush")
  }

  private var appStartNanos: Long = 0L
  private var apiToken: String? = null
  private var sampleIntervalMs: Long = DEFAULT_SAMPLE_INTERVAL_MS
  private var enableBackgroundSampling: Boolean = false
  private var inForeground: Boolean = false

  private var sessionId: String? = null
  private var deviceInfo: JSONObject? = null
  private var didRecordStartupTiming: Boolean = false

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
      val movedSessions = dataStore?.promoteStaleCurrentSessions(sessionId) ?: 0
      AnalyticsLogger.i(
        "Early init complete. sessionId=$sessionId appStartNanos=$appStartNanos promoted=$movedSessions"
      )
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
      val movedSessions = dataStore?.promoteStaleCurrentSessions(sessionId) ?: 0
      AnalyticsLogger.i(
        "Setup received. sampleIntervalMs=${this.sampleIntervalMs} backgroundSampling=$enableBackgroundSampling " +
          "tokenPresent=${apiToken.isNotBlank()} promoted=$movedSessions"
      )
      val hasPendingPayloads = dataStore?.pendingPayloadFiles()?.isNotEmpty() == true
      if (hasPendingPayloads) {
        AnalyticsLogger.i("Pending payloads detected during setup. Scheduling upload.")
        BackgroundTransport.schedule(appContext, this.apiToken)
        flushCallbackExecutor.execute {
          val uploadResult = uploadPending(appContext)
          AnalyticsLogger.i("Setup-triggered uploadPending result=$uploadResult")
        }
      }

      if (inForeground) {
        ensureSessionLocked()
        startSamplingLocked()
      }
    }
  }

  fun onAppForeground() {
    synchronized(lock) {
      inForeground = true
      AnalyticsLogger.d("App entered foreground.")
      if (!apiToken.isNullOrBlank()) {
        ensureSessionLocked()
        startSamplingLocked()
      } else {
        AnalyticsLogger.d("Foreground ignored: setup() not called yet.")
      }
    }
  }

  fun onAppBackground() {
    synchronized(lock) {
      inForeground = false
      AnalyticsLogger.d("App entered background.")
      if (!enableBackgroundSampling) {
        stopSamplingLocked()
      }
      drainPerformanceEntriesLocked()
      flushToDiskLocked()
      appContextRef?.get()?.let { BackgroundTransport.schedule(it, apiToken) }
    }
  }

  fun flushNow(context: Context? = null) {
    AnalyticsLogger.i("flushNow() requested from JS.")
    synchronized(lock) {
      context?.applicationContext?.let { appContextRef = WeakReference(it) }
      if (context != null && dataStore == null) {
        dataStore = DataStore(context.applicationContext.filesDir)
      }
      if (!apiToken.isNullOrBlank()) {
        ensureSessionLocked()
        val callbackExecutor = scheduler ?: flushCallbackExecutor
        collectAndBufferSampleLocked(callbackExecutor) {
          synchronized(lock) {
            flushToDiskLocked()
          }
          val uploadResult = uploadPending(context ?: appContextRef?.get())
          AnalyticsLogger.i("flushNow() uploadPending result=$uploadResult")
        }
      } else {
        AnalyticsLogger.w("flushNow() skipped: setup() has not provided an API token yet.")
      }
    }
  }

  fun uploadPending(context: Context?): Boolean {
    AnalyticsLogger.d("uploadPending() called.")
    val localStore = synchronized(lock) {
      if (dataStore == null && context != null) {
        dataStore = DataStore(context.applicationContext.filesDir)
      }
      dataStore
    } ?: return false

    val result = BackgroundTransport.uploadPending(localStore, apiToken)
    AnalyticsLogger.i("uploadPending() finished result=$result")
    return result
  }

  private fun ensureSessionLocked() {
    if (sessionId == null) {
      sessionId = UUID.randomUUID().toString()
      didRecordStartupTiming = false
      AnalyticsLogger.i("Created sessionId=$sessionId")
    }

    if (deviceInfo == null) {
      val currentContext = appContextRef?.get() ?: return
      deviceInfo = DeviceInfo.collect(currentContext).apply {
        put("appStartNanos", appStartNanos)
      }
      AnalyticsLogger.d("Device info captured for sessionId=$sessionId")
    }

    recordStartupTimingIfNeededLocked()
  }

  private fun startSamplingLocked() {
    if (scheduler != null) {
      return
    }

    scheduler = Executors.newSingleThreadScheduledExecutor { runnable ->
      Thread(runnable, "MargeloAnalyticsSampler")
    }.also { executor ->
      executor.scheduleWithFixedDelay(
        { synchronized(lock) { collectAndBufferSampleLocked(executor) } },
        0L,
        sampleIntervalMs,
        TimeUnit.MILLISECONDS
      )
    }
    AnalyticsLogger.i("Sampling started with intervalMs=$sampleIntervalMs")
  }

  private fun stopSamplingLocked() {
    scheduler?.shutdownNow()
    scheduler = null
    AnalyticsLogger.i("Sampling stopped.")
  }

  private fun collectAndBufferSampleLocked(
    callbackExecutor: Executor,
    onComplete: (() -> Unit)? = null
  ) {
    if (appContextRef?.get() == null) {
      onComplete?.invoke()
      return
    }
    if (dataStore == null) {
      onComplete?.invoke()
      return
    }

    JSRuntimeMetrics.getHeapInfoAsync(
      executor = callbackExecutor,
      callback = HeapInfoCallback { jsHeapMetrics ->
        synchronized(lock) {
          val currentContext = appContextRef?.get()
          val currentDataStore = dataStore
          if (currentContext != null && currentDataStore != null) {
            val timestamp = System.currentTimeMillis()
            val memoryMetrics = MetricsCollector.collectMemory(currentContext).toMutableMap()
            memoryMetrics.putAll(jsHeapMetrics)
            val cpuMetrics = MetricsCollector.collectCpu()
            val samples = mutableListOf(
              MetricSample("memory", timestamp, memoryMetrics),
              MetricSample("cpu", timestamp, cpuMetrics)
            )
            val performanceSamples = PerformanceTimelineMetrics.drainAsSamples(timestamp)
            if (performanceSamples.isNotEmpty()) {
              samples.addAll(performanceSamples)
            }
            currentDataStore.addSamples(samples)
            if (!inForeground && !enableBackgroundSampling) {
              flushToDiskLocked()
            }
            AnalyticsLogger.d(
              "Collected ${samples.size} samples at ts=$timestamp for sessionId=$sessionId " +
                "(performance=${performanceSamples.size})"
            )
          } else {
            AnalyticsLogger.w("Skipping sample storage: context or DataStore unavailable.")
          }
        }
        onComplete?.invoke()
      }
    )
  }

  private fun flushToDiskLocked() {
    val currentSessionId = sessionId ?: return
    val currentDeviceInfo = deviceInfo ?: return
    val currentDataStore = dataStore ?: return
    val file = currentDataStore.flushCurrentSessionToDisk(currentSessionId, currentDeviceInfo)
    if (file != null) {
      AnalyticsLogger.d("Session flush complete: ${file.absolutePath}")
    } else {
      AnalyticsLogger.d("Session flush skipped: no buffered samples.")
    }
  }

  private fun recordStartupTimingIfNeededLocked() {
    if (didRecordStartupTiming) {
      return
    }
    val currentDataStore = dataStore ?: return
    didRecordStartupTiming = true

    val startupTimingMetrics = PerformanceTimelineMetrics.getStartupTimingMetrics()
    if (startupTimingMetrics.isEmpty()) {
      AnalyticsLogger.d("RN startup timing metrics were not available.")
      return
    }

    currentDataStore.addSamples(
      listOf(
        MetricSample(
          type = "startup",
          timestamp = System.currentTimeMillis(),
          metrics = startupTimingMetrics
        )
      )
    )
    AnalyticsLogger.d("Captured startup timing metrics (${startupTimingMetrics.size} keys).")
  }

  private fun drainPerformanceEntriesLocked() {
    val currentDataStore = dataStore ?: return
    val timestamp = System.currentTimeMillis()
    val performanceSamples = PerformanceTimelineMetrics.drainAsSamples(timestamp)
    if (performanceSamples.isEmpty()) {
      return
    }

    currentDataStore.addSamples(performanceSamples)
    AnalyticsLogger.d("Buffered ${performanceSamples.size} performance entries at ts=$timestamp")
  }
}
