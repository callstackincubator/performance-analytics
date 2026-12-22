package com.callstack.performanceanalytics

import com.margelo.analytics.nativecore.BackgroundTransport

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.view.View
import com.callstack.performanceanalytics.touch.TouchTracker
import org.json.JSONObject
import java.lang.ref.WeakReference
import java.util.Locale
import java.util.UUID
import java.util.concurrent.Executor
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit

enum class AppStartType(val metricValue: Double) {
  COLD(1.0),
  WARM(2.0)
}

data class AppStartInfo(
  val startNanos: Long,
  val startType: AppStartType
)

object AnalyticsNativeSdk {
  private const val DEFAULT_SAMPLE_INTERVAL_MS = 10_000L
  private const val UPLOAD_INTERVAL_SECONDS = 60L
  private const val BATTERY_SAMPLE_INTERVAL_MS = 60_000L
  private const val STARTUP_TIMING_START_KEY = "reactNativeStartupStartTimeMs"
  private const val STARTUP_TIMING_END_KEY = "reactNativeStartupEndTimeMs"
  private const val STARTUP_TIMING_DURATION_KEY = "reactNativeStartupTotalDurationMs"

  private const val COLD_START_THRESHOLD_NS = 3_000_000_000L // 3 seconds
  private const val APP_START_TIME_KEY = "appStartTimeMs"
  private const val APP_START_TIME_START_KEY = "appStartTimeStartUptimeMs"
  private const val APP_START_TIME_END_KEY = "appStartTimeEndUptimeMs"
  private const val APP_START_TIME_TYPE_KEY = "appStartTimeType"

  private val lock = Any()
  private var appContextRef: WeakReference<Context>? = null
  private var dataStore: DataStore? = null
  private var scheduler: ScheduledExecutorService? = null
  private val uploadExecutor: Executor = Executors.newSingleThreadExecutor { runnable ->
    Thread(runnable, "MargeloAnalyticsFlush")
  }

  @Volatile
  private var runtimeMetricsProvider: RuntimeMetricsProvider = NoopRuntimeMetricsProvider

  private val mainHandler by lazy { Handler(Looper.getMainLooper()) }
  private var autoInjectNativeFCP = false
  private var fcpCaptured = false
  private var pendingFCPView: WeakReference<View>? = null

  /** The start of the process, 0 while unknown. */
  private var appStartNanos: Long = 0L
  private var earlyInitNanos: Long = 0L
  private var appStartEpochMs: Long = 0L
  val processStartUptimeMs: Double?
    get() = synchronized(lock) {
      if (appStartNanos == 0L) null else appStartNanos / 1_000_000.0
    }
  private var firstActivityCreatedNanos: Long = 0L
  private var firstActivityCreatedName: String? = null
  private var host: String? = null
  private var apiKey: String? = null
  private var sampleIntervalMs: Long = DEFAULT_SAMPLE_INTERVAL_MS
  private var enableBackgroundSampling: Boolean = false
  private var inForeground: Boolean = false

  private var sessionId: String? = null
  private var deviceInfo: JSONObject? = null
  private var sessionMetadata: JSONObject? = null
  private var didRecordStartupTiming: Boolean = false
  private var lastThermalMetricsSignature: String? = null
  private var lastBatteryMetricsSignature: String? = null
  private var lastBatterySampleTimestampMs: Long = 0L

  private var labOverrides: LabOverrides? = null

  /** Written in [setup] under [lock]; read without it from the JS thread (`labEvent`). */
  @Volatile
  private var labSink: LabSink? = null

  /** The app's manifest flag, looked up once: it cannot change while the process runs. */
  @Volatile
  private var labCompiledIn: Boolean? = null

  /**
   * True when this is a lab build (flag in the app's manifest). Safe to ask before [setup] has run: JS asks right after
   * calling `setup`, which React Native runs on another thread.
   */
  fun labEnabled(context: Context?): Boolean =
    labCompiledIn ?: (context != null && LabMode.compiledIn(context).also { labCompiledIn = it })

  /** Lab-mode options from JS (`AnalyticsConfig.lab`). Must be called before `setup`; ignored unless the build has the lab flag. */
  fun configureLab(sampleIntervalMs: Double?) {
    synchronized(lock) { labOverrides = LabOverrides(sampleIntervalMs) }
  }

  /** Lab mode only: the app's `performance.mark` / `performance.measure`, forwarded by the JS layer. `startMs` is on the `System.nanoTime()` clock. */
  fun labEvent(name: String, kind: String, startMs: Double, durationMs: Double) {
    labSink?.recordEvent(name, kind, tm = startMs + durationMs, startMs = startMs, durationMs = durationMs)
  }

  /**
   * Returns the effective app start info, accounting for cold vs warm start.
   * Cold start: uses process start time (appStartNanos).
   * Warm start: uses first activity creation time (firstActivityCreatedNanos).
   * Returns null until both early initialization and first activity creation have been observed.
   */
  fun getAppStartInfo(): AppStartInfo? = synchronized(lock) { resolveAppStartInfoLocked() }

  private fun resolveAppStartInfoLocked(): AppStartInfo? =
    resolveAppStartInfo(appStartNanos, earlyInitNanos, firstActivityCreatedNanos)

  /** The type comes from the time since early initialization: a slow process creation must not turn a cold start into a warm one. */
  internal fun resolveAppStartInfo(
    appStartNanos: Long,
    earlyInitNanos: Long,
    firstActivityCreatedNanos: Long
  ): AppStartInfo? {
    if (appStartNanos == 0L || firstActivityCreatedNanos == 0L) return null

    val deltaNanos = firstActivityCreatedNanos - earlyInitNanos
    return if (deltaNanos in 0..COLD_START_THRESHOLD_NS) {
      AppStartInfo(appStartNanos, AppStartType.COLD)
    } else {
      AppStartInfo(firstActivityCreatedNanos, AppStartType.WARM)
    }
  }

  fun setRuntimeMetricsProvider(provider: RuntimeMetricsProvider?) {
    runtimeMetricsProvider = provider ?: NoopRuntimeMetricsProvider
  }

  fun setup(context: Context, config: AnalyticsNativeConfig) {
    setup(
      context = context,
      host = config.host,
      apiKey = config.apiKey,
      sampleIntervalMs = config.sampleIntervalMs,
      enableBackgroundSampling = config.enableBackgroundSampling,
      autoInjectFCP = config.autoInjectFCP,
      enableTouchTracking = config.enableTouchTracking
    )
  }

  fun setup(
    context: Context,
    host: String,
    apiKey: String,
    sampleIntervalMs: Long,
    enableBackgroundSampling: Boolean,
    autoInjectFCP: Boolean = true,
    enableTouchTracking: Boolean = false
  ) {
    synchronized(lock) {
      val appContext = context.applicationContext
      appContextRef = WeakReference(appContext)
      autoInjectNativeFCP = autoInjectFCP
      val lab = LabMode.resolve(labEnabled(appContext), labOverrides)
      if (lab != null) {
        // Keep production credentials, the session store and its sampler out of a lab process.
        if (labSink == null) labSink = LabSink(lab, appContext).also { it.start() }
        return@synchronized
      }
      val allowed = BackgroundTransport.allowsHost(host, appContext.applicationInfo.flags)
      if (!allowed) {
        AnalyticsLogger.e("Invalid SDK host. Production builds require HTTPS.")
        return
      }
      this.host = host
      this.apiKey = apiKey
      ManualPerformanceEntries.setEnabled(true)
      this.sampleIntervalMs = LabMode.clampNormalInterval(sampleIntervalMs)
      this.enableBackgroundSampling = enableBackgroundSampling
      if (dataStore == null) {
        dataStore = DataStore(appContext.filesDir)
      }
      if (sessionId == null) {
        sessionId = UUID.randomUUID().toString()
        resetEnvironmentalMetricsStateLocked()
      }
      val movedSessions = dataStore?.promoteStaleCurrentSessions(sessionId) ?: 0
      AnalyticsLogger.i(
        "Setup received. sampleIntervalMs=${this.sampleIntervalMs} backgroundSampling=$enableBackgroundSampling " +
          "tokenPresent=${apiKey.isNotBlank()} promoted=$movedSessions"
      )
      requestUploadLocked()

      if (inForeground || enableBackgroundSampling) {
        ensureSessionLocked()
        startSamplingLocked()
      }
    }

    FrameCollector.enable()
    if (autoInjectFCP) {
      observeNativeFCPIfNeeded()
    }

    // Lab mode keeps observer cost low: no touch tracking.
    if (enableTouchTracking && !labEnabled(context.applicationContext)) {
      TouchTracker.enable()
      AutoLifecycleCallbacks.currentActivity?.get()?.let {
        TouchTracker.installOnActivity(it)
      }
    } else {
      TouchTracker.disable()
    }
  }

  internal fun activeStore(uploadHost: String, key: String): DataStore? = synchronized(lock) {
    if (host == uploadHost && apiKey == key) dataStore else null
  }

  fun withdrawConsent(context: Context) {
    val app = context.applicationContext
    synchronized(lock) {
      stopSamplingLocked()
      host = null
      apiKey = null
      autoInjectNativeFCP = false
      runtimeMetricsProvider = NoopRuntimeMetricsProvider
      TouchTracker.disable()
      FrameCollector.disable()
      ManualPerformanceEntries.setEnabled(false)
      val store = dataStore ?: DataStore(app.filesDir)
      store.discard()
      dataStore = null
      sessionId = null
      deviceInfo = null
      sessionMetadata = null
      BackgroundTransport.cancelUploads(app)
    }
  }

  fun flushNow(context: Context? = null) {
    if (labEnabled(context)) return
    AnalyticsLogger.i("flushNow() requested.")
    synchronized(lock) {
      context?.applicationContext?.let { appContextRef = WeakReference(it) }
      if (context != null && dataStore == null) {
        dataStore = DataStore(context.applicationContext.filesDir)
      }
      if (!apiKey.isNullOrBlank()) {
        ensureSessionLocked()
        sealAndUploadLocked()
      } else {
        AnalyticsLogger.w("flushNow() skipped: setup() has not provided an API token yet.")
      }
    }
  }

  fun readStoredPayloadFilesForDebug(context: Context? = null): DebugStoredPayloadFiles {
    if (labEnabled(context)) {
      return DebugStoredPayloadFiles(current = emptyList(), pending = emptyList())
    }
    synchronized(lock) {
      context?.applicationContext?.let { appContextRef = WeakReference(it) }
      if (dataStore == null) {
        val appContext = context?.applicationContext ?: appContextRef?.get()
        if (appContext != null) {
          dataStore = DataStore(appContext.filesDir)
        }
      }

      // Materialize the active session payload for debug reads so callers can inspect
      // the generated JSON even while the app is still in foreground.
      if (!apiKey.isNullOrBlank()) {
        ensureSessionLocked()
      }
      flushToDiskLocked()

      return dataStore?.readStoredPayloadFilesForDebug()
        ?: DebugStoredPayloadFiles(current = emptyList(), pending = emptyList())
    }
  }

  fun mark(name: String, atMs: Double? = null) {
    if (labCompiledIn == true) return
    ManualPerformanceEntries.mark(name, atMs ?: System.currentTimeMillis().toDouble())
  }

  fun measure(name: String, startMark: String, endMark: String? = null): Boolean {
    if (labCompiledIn == true) return false
    return ManualPerformanceEntries.measure(name, startMark, endMark)
  }

  fun recordEntry(entry: PerformanceEntry) {
    enqueueEntry(entry)
  }

  internal fun enqueueEntry(entry: PerformanceEntry): Boolean {
    val sink = labSink
    if (sink != null && entry.entryType == "metric") {
      sink.recordEvent(entry.name, "native", LabSink.nowMs(), detail = entry.labMetricDetail())
      return true
    }
    if (labCompiledIn == true) return false
    return ManualPerformanceEntries.enqueue(entry)
  }

  fun onEarlyInit(context: Context, appStartNanos: Long) {
    synchronized(lock) {
      val appContext = context.applicationContext
      appContextRef = WeakReference(appContext)
      if (earlyInitNanos == 0L) {
        earlyInitNanos = System.nanoTime()
        this.appStartNanos = appStartNanos
        appStartEpochMs = System.currentTimeMillis()
      }
      if (labEnabled(appContext)) return
      if (dataStore == null) {
        dataStore = DataStore(appContext.filesDir)
      }
      if (sessionId == null) {
        sessionId = UUID.randomUUID().toString()
        resetEnvironmentalMetricsStateLocked()
      }
      val movedSessions = dataStore?.promoteStaleCurrentSessions(sessionId) ?: 0
      AnalyticsLogger.i(
        "Early init complete. sessionId=$sessionId appStartNanos=$appStartNanos promoted=$movedSessions"
      )
    }
  }

  fun onFirstActivityCreated(activityCreatedNanos: Long, activityName: String) {
    synchronized(lock) {
      if (firstActivityCreatedNanos == 0L) {
        firstActivityCreatedNanos = activityCreatedNanos
        firstActivityCreatedName = activityName
        AnalyticsLogger.d(
          "First activity created. activity=$activityName activityCreatedNanos=$activityCreatedNanos appStartNanos=$appStartNanos"
        )
      }
    }
  }

  fun onAppForeground() {
    synchronized(lock) {
      inForeground = true
      if (autoInjectNativeFCP) observeNativeFCPIfNeeded()
      AnalyticsLogger.d("App entered foreground.")
      if (!apiKey.isNullOrBlank()) {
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
      if (labCompiledIn == true) return
      AnalyticsLogger.d("App entered background.")
      if (!enableBackgroundSampling) {
        stopSamplingLocked()
      }
      sealAndUploadLocked()
    }
  }

  private fun sealAndUploadLocked() {
    flushToDiskLocked(seal = true)
    requestUploadLocked()
  }

  private fun requestUploadLocked() {
    val context = appContextRef?.get() ?: return
    val store = dataStore ?: return
    val uploadHost = host ?: return
    val key = apiKey ?: return
    uploadExecutor.execute {
      val success = BackgroundTransport.uploadPending(store, uploadHost, key)
      if (!success) synchronized(lock) {
        if (dataStore === store && apiKey != null) BackgroundTransport.schedule(context, uploadHost, key)
      }
    }
  }

  fun uploadPending(context: Context?): Boolean {
    if (labEnabled(context)) return false
    val store = synchronized(lock) {
      if (dataStore == null && context != null) {
        dataStore = DataStore(context.applicationContext.filesDir)
      }
      dataStore
    } ?: return false
    return BackgroundTransport.uploadPending(store, host, apiKey)
  }

  fun onReactNativeStartupMarker() {
    synchronized(lock) {
      if (apiKey.isNullOrBlank()) {
        return
      }
      ensureSessionLocked()
    }
  }

  private fun ensureSessionLocked() {
    if (sessionId == null) {
      sessionId = UUID.randomUUID().toString()
      sessionMetadata = null
      didRecordStartupTiming = false
      resetEnvironmentalMetricsStateLocked()
      AnalyticsLogger.i("Created sessionId=$sessionId")
    }

    if (deviceInfo == null) {
      val currentContext = appContextRef?.get() ?: return
      deviceInfo = DeviceInfo.collect(currentContext).apply {
        put("appStartNanos", appStartNanos)
        if (appStartEpochMs > 0) put("appStartEpochMs", appStartEpochMs)
      }
      AnalyticsLogger.d("Device info captured for sessionId=$sessionId")
    }

    if (sessionMetadata == null) {
      sessionMetadata = runtimeMetricsProvider.metadata().toJsonObject()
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
      executor.scheduleWithFixedDelay(
        { synchronized(lock) { if (scheduler === executor) sealAndUploadLocked() } },
        UPLOAD_INTERVAL_SECONDS,
        UPLOAD_INTERVAL_SECONDS,
        TimeUnit.SECONDS
      )
    }
    AnalyticsLogger.i("Sampling started with intervalMs=$sampleIntervalMs")
  }

  private fun stopSamplingLocked() {
    scheduler?.shutdownNow()
    scheduler = null
    AnalyticsLogger.i("Sampling stopped.")
  }

  private fun collectAndBufferSampleLocked(callbackExecutor: Executor) {
    if (scheduler !== callbackExecutor || dataStore == null) return

    runtimeMetricsProvider.getHeapInfoAsync(
      executor = callbackExecutor,
      callback = HeapMetricsCallback { jsHeapMetrics ->
        synchronized(lock) {
          if (scheduler !== callbackExecutor) return@HeapMetricsCallback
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
            appendThermalSampleIfChangedLocked(samples, timestamp, currentContext)
            appendBatterySampleIfChangedLocked(samples, timestamp, currentContext)
            currentDataStore.addSamples(samples)
            if (inForeground || enableBackgroundSampling) {
              flushToDiskLocked()
            } else {
              sealAndUploadLocked()
            }
          } else {
            AnalyticsLogger.w("Skipping sample storage: context or DataStore unavailable.")
          }
        }
      }
    )
  }

  fun markFrameScope(screen: String, phase: String, from: String, transition: String) {
    FrameCollector.mark(screen, phase, from, transition)
  }

  fun finishFrameTransition(transition: String, outcome: String) {
    FrameCollector.finish(transition, outcome)
  }

  internal fun onFrameListenerDrained() {
    synchronized(lock) {
      if (!inForeground && labCompiledIn != true) sealAndUploadLocked()
    }
  }

  private fun bufferFrameSamplesLocked() {
    val store = dataStore ?: return
    val timestamp = System.currentTimeMillis()
    val samples = FrameCollector.drain(timestamp)
    if (samples.isNotEmpty()) store.addSamples(samples)
  }

  private fun flushToDiskLocked(seal: Boolean = false) {
    if (apiKey == null) return
    drainPerformanceEntriesLocked()
    bufferFrameSamplesLocked()
    val currentSessionId = sessionId ?: return
    val currentDeviceInfo = deviceInfo ?: return
    val currentDataStore = dataStore ?: return
    val metadata = sessionMetadata ?: JSONObject()
    val startInfo = resolveAppStartInfoLocked()
    if (startInfo != null) {
      val startType = startInfo.startType.name.lowercase()
      metadata.put("appStartType", startType)
    }
    val file = currentDataStore.flushCurrentSessionToDisk(
      sessionId = currentSessionId,
      device = currentDeviceInfo,
      sessionMetadata = metadata,
      seal = seal
    )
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

    val startupTimingMetrics = runtimeMetricsProvider.startupTimingMetrics()
    if (startupTimingMetrics.isEmpty()) {
      return
    }
    if (!hasCompleteStartupTimingMetrics(startupTimingMetrics)) {
      return
    }

    val appStartInfo = resolveAppStartInfoLocked() ?: return
    didRecordStartupTiming = true

    val augmentedMetrics = startupTimingMetrics.toMutableMap()
    val dimensions = mutableMapOf<String, String>()
    appendAppStartTimeMetrics(augmentedMetrics, dimensions, appStartInfo)

    currentDataStore.addSamples(
      listOf(
        MetricSample(
          type = "startup",
          timestamp = System.currentTimeMillis(),
          metrics = augmentedMetrics,
          dimensions = dimensions
        )
      )
    )
    AnalyticsLogger.d("Captured startup timing metrics (${augmentedMetrics.size} keys).")
  }

  private fun appendAppStartTimeMetrics(
    metrics: MutableMap<String, Double>,
    dimensions: MutableMap<String, String>,
    appStartInfo: AppStartInfo
  ) {
    val rnEndTimeMs = metrics[STARTUP_TIMING_END_KEY] ?: return

    val startMs = appStartInfo.startNanos / 1_000_000.0
    metrics[APP_START_TIME_TYPE_KEY] = appStartInfo.startType.metricValue
    metrics[APP_START_TIME_START_KEY] = startMs
    val durationMs = rnEndTimeMs - startMs

    if (durationMs < 0) {
      AnalyticsLogger.w(
        "Negative app start time computed (${durationMs}ms). " +
          "startMs=$startMs rnEndTimeMs=$rnEndTimeMs startType=${appStartInfo.startType}. Skipping."
      )
      return
    }

    metrics[APP_START_TIME_KEY] = durationMs
    metrics[APP_START_TIME_END_KEY] = rnEndTimeMs

    firstActivityCreatedName?.let { dimensions["appStartActivityName"] = it }

    AnalyticsLogger.i(
      "App start time: ${durationMs}ms (type=${appStartInfo.startType.name.lowercase()}, " +
        "activity=${firstActivityCreatedName}, startMs=$startMs, endMs=$rnEndTimeMs)"
    )
  }

  private fun hasCompleteStartupTimingMetrics(metrics: Map<String, Double>): Boolean {
    if (metrics.containsKey(STARTUP_TIMING_DURATION_KEY)) {
      return true
    }
    return metrics.containsKey(STARTUP_TIMING_START_KEY) &&
      metrics.containsKey(STARTUP_TIMING_END_KEY)
  }

  private fun drainPerformanceEntriesLocked() {
    val currentDataStore = dataStore ?: return
    val timestamp = System.currentTimeMillis()

    val runtimePerformanceSamples = runtimeMetricsProvider.drainPerformanceSamples(timestamp)
    val manualPerformanceSamples = ManualPerformanceEntries.drainAsSamples(timestamp)

    val allPerformanceSamples = mutableListOf<MetricSample>().apply {
      addAll(runtimePerformanceSamples)
      addAll(manualPerformanceSamples)
    }

    if (allPerformanceSamples.isEmpty()) {
      return
    }

    currentDataStore.addSamples(allPerformanceSamples)
    AnalyticsLogger.d(
      "Buffered ${allPerformanceSamples.size} performance entries at ts=$timestamp " +
        "(runtime=${runtimePerformanceSamples.size}, manual=${manualPerformanceSamples.size})"
    )
  }

  private fun appendThermalSampleIfChangedLocked(
    samples: MutableList<MetricSample>,
    timestamp: Long,
    context: Context
  ) {
    val thermalMetrics = MetricsCollector.collectThermal(context)
    val signature = metricsSignature(thermalMetrics)
    if (signature == lastThermalMetricsSignature) {
      return
    }

    lastThermalMetricsSignature = signature
    samples.add(
      MetricSample(
        type = "thermal",
        timestamp = timestamp,
        metrics = thermalMetrics
      )
    )
  }

  private fun appendBatterySampleIfChangedLocked(
    samples: MutableList<MetricSample>,
    timestamp: Long,
    context: Context
  ) {
    if (!shouldSampleBatteryLocked(timestamp)) {
      return
    }

    val batteryMetrics = MetricsCollector.collectBattery(context)
    lastBatterySampleTimestampMs = timestamp
    val signature = metricsSignature(batteryMetrics)
    if (signature == lastBatteryMetricsSignature) {
      return
    }

    lastBatteryMetricsSignature = signature
    samples.add(
      MetricSample(
        type = "battery",
        timestamp = timestamp,
        metrics = batteryMetrics
      )
    )
  }

  private fun shouldSampleBatteryLocked(timestamp: Long): Boolean {
    return lastBatterySampleTimestampMs == 0L ||
      timestamp - lastBatterySampleTimestampMs >= BATTERY_SAMPLE_INTERVAL_MS
  }

  private fun metricsSignature(metrics: Map<String, Double>): String {
    return metrics.toSortedMap().entries.joinToString(separator = "|") { (key, value) ->
      "$key=${String.format(Locale.US, "%.6f", value)}"
    }
  }

  private fun resetEnvironmentalMetricsStateLocked() {
    lastThermalMetricsSignature = null
    lastBatteryMetricsSignature = null
    lastBatterySampleTimestampMs = 0L
  }

  private fun observeNativeFCPIfNeeded() {
    mainHandler.post {
      val activity = AutoLifecycleCallbacks.currentActivity?.get() ?: return@post
      observeFirstContentfulPaint(activity.window.decorView, "auto")
    }
  }

  /** Called on the UI thread when the app or React root has content to draw. */
  fun observeFirstContentfulPaint(root: View, source: String) {
    if (fcpCaptured || pendingFCPView?.get() === root) return
    pendingFCPView = WeakReference(root)
    FirstDrawDoneListener.registerForNextDraw(root) {
      if (fcpCaptured) return@registerForNextDraw
      pendingFCPView = null
      val timestampMs = System.currentTimeMillis().toDouble()
      val endNanos = System.nanoTime()
      val start = getAppStartInfo() ?: return@registerForNextDraw
      val durationMs = (endNanos - start.startNanos) / 1_000_000.0
      val startType = start.startType.name.lowercase()
      val dimensions = mapOf("fcpSource" to source, "appStartType" to startType)
      val entry = PerformanceEntry(
        name = "app.fcp",
        entryType = "measure",
        startTimeMs = timestampMs - durationMs,
        durationMs = durationMs,
        dimensions = dimensions
      )
      fcpCaptured = true
      // lab mode: the same two points as events on the device clock (no-ops otherwise)
      val startMs = start.startNanos / 1_000_000.0
      labSink?.recordEvent("app.launchStart", "native", tm = startMs, detail = mapOf("startType" to startType))
      labSink?.recordEvent("app.fcp", "native", tm = endNanos / 1_000_000.0, startMs = startMs, durationMs = durationMs, detail = mapOf("startType" to startType, "source" to source))
      if (labSink == null) ManualPerformanceEntries.record(entry)
    }
  }

  private fun Map<String, Any>.toJsonObject(): JSONObject? {
    if (isEmpty()) {
      return null
    }
    return JSONObject().apply {
      forEach { (key, value) ->
        put(key, JSONObject.wrap(value))
      }
    }
  }
}
