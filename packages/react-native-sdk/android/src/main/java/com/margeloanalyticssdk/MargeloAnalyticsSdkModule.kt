package com.margeloanalyticssdk

import androidx.annotation.Keep
import com.facebook.jni.HybridData
import com.facebook.proguard.annotations.DoNotStrip
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactMarker
import com.facebook.react.bridge.ReactMarkerConstants
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.bridge.WritableMap
import com.facebook.react.bridge.WritableArray
import com.facebook.react.common.annotations.FrameworkAPI
import com.facebook.react.common.annotations.UnstableReactNativeAPI
import com.facebook.react.turbomodule.core.CallInvokerHolderImpl
import com.facebook.react.uimanager.UIManagerHelper
import com.callstack.performanceanalytics.ThreadBenchmark
import com.callstack.performanceanalytics.AnalyticsNativeConfig
import com.callstack.performanceanalytics.AnalyticsLogger
import com.callstack.performanceanalytics.AnalyticsNativeSdk
import com.callstack.performanceanalytics.DebugPayloadFile
import com.callstack.performanceanalytics.PerformanceEntry

@DoNotStrip
@Keep
@OptIn(FrameworkAPI::class, UnstableReactNativeAPI::class)
@Suppress("KotlinJniMissingFunction")
class MargeloAnalyticsSdkModule(reactContext: ReactApplicationContext) :
  NativeMargeloAnalyticsSdkSpec(reactContext) {

  @Suppress("unused")
  private val mHybridData: HybridData = initHybrid()
  private var didInstallCppBindings = false
  private val contentAppearedListener = ReactMarker.MarkerListener { name, _, rootTag ->
    if (name == ReactMarkerConstants.CONTENT_APPEARED) {
      val manager = UIManagerHelper.getUIManagerForReactTag(reactApplicationContext, rootTag)
      val root = manager?.resolveView(rootTag)
      if (root != null) AnalyticsNativeSdk.observeFirstContentfulPaint(root, "auto-rn")
    }
  }

  @Synchronized
  private fun installCppBindingsIfNeeded() {
    if (didInstallCppBindings) {
      return
    }

    val jsContext =
      reactApplicationContext.javaScriptContextHolder
        ?: throw IllegalStateException(
          "ReactApplicationContext.javaScriptContextHolder is null."
        )

    val callInvokerHolder =
      reactApplicationContext.jsCallInvokerHolder as? CallInvokerHolderImpl
        ?: throw IllegalStateException(
          "ReactApplicationContext.jsCallInvokerHolder is null."
        )

    install(jsContext.get(), callInvokerHolder)
    didInstallCppBindings = true
  }

  override fun setup(
    host: String,
    apiKey: String,
    sampleIntervalMs: Double,
    enableBackgroundSampling: Boolean,
    autoInjectFCP: Boolean,
    enableTouchTracking: Boolean
  ) {
    installCppBindingsIfNeeded()
    AnalyticsNativeSdk.setRuntimeMetricsProvider(ReactNativeRuntimeMetricsProvider)

    val samplingIntervalMs = sampleIntervalMs.toLong()
    val nativeConfig = AnalyticsNativeConfig(
      host = host,
      apiKey = apiKey,
      sampleIntervalMs = samplingIntervalMs,
      enableBackgroundSampling = enableBackgroundSampling,
      autoInjectFCP = false,
      enableTouchTracking = enableTouchTracking
    )
    AnalyticsNativeSdk.setup(context = reactApplicationContext, config = nativeConfig)

    if (autoInjectFCP) {
      ReactMarker.addListener(contentAppearedListener)
    } else {
      ReactMarker.removeListener(contentAppearedListener)
    }
  }

  override fun recordMetric(name: String, timestampMs: Double, metrics: ReadableMap, dimensions: ReadableMap) {
    val values = mutableMapOf<String, Double>()
    for ((key, value) in metrics.entryIterator) values[key] = value as Double
    val labels = mutableMapOf<String, String>()
    for ((key, value) in dimensions.entryIterator) labels[key] = value as String
    val entry = PerformanceEntry(name, "metric", timestampMs, 0.0, values, labels)
    AnalyticsNativeSdk.recordEntry(entry)
  }

  private val benchmarkWindows = mutableMapOf<Double, ThreadBenchmark>()
  private var nextBenchmarkHandle = 0.0

  @Synchronized
  override fun beginThreadBenchmark(name: String): Double {
    val handle = ++nextBenchmarkHandle
    benchmarkWindows[handle] = ThreadBenchmark(name)
    return handle
  }

  @Synchronized
  override fun endThreadBenchmark(handle: Double): WritableMap {
    val window = checkNotNull(benchmarkWindows[handle]) { "Unknown benchmark window." }
    val result = window.end()
    benchmarkWindows.remove(handle)
    val map = Arguments.createMap()
    map.putString("name", result.name)
    val tid = result.threadId.toDouble()
    map.putDouble("threadId", tid)
    map.putDouble("elapsedMs", result.elapsedMs)
    map.putDouble("threadCpuMs", result.threadCpuMs)
    map.putBoolean("countersAvailable", result.countersAvailable)
    result.instructions?.toDouble()?.let { map.putDouble("instructions", it) }
    result.cycles?.toDouble()?.let { map.putDouble("cycles", it) }
    result.timeEnabledNs?.toDouble()?.let { map.putDouble("timeEnabledNs", it) }
    result.timeRunningNs?.toDouble()?.let { map.putDouble("timeRunningNs", it) }
    result.counterErrno?.toDouble()?.let { map.putDouble("counterErrno", it) }
    return map
  }

  @Synchronized
  override fun invalidate() {
    for (window in benchmarkWindows.values) window.close()
    benchmarkWindows.clear()
    ReactMarker.removeListener(contentAppearedListener)
    super.invalidate()
  }

  override fun getStartupMarks(): WritableMap {
    val marks = Arguments.createMap()
    val processStart = AnalyticsNativeSdk.processStartUptimeMs
    if (processStart != null) marks.putDouble("processStart", processStart)
    val launch = AnalyticsNativeSdk.getAppStartInfo()
    if (launch != null) {
      val startMs = launch.startNanos / 1_000_000.0
      val type = launch.startType.name.lowercase()
      marks.putDouble("launchStart", startMs)
      marks.putString("startType", type)
    }
    return marks
  }

  override fun markFrameScope(screen: String, phase: String, from: String, transition: String) {
    AnalyticsNativeSdk.markFrameScope(screen, phase, from, transition)
  }

  override fun finishFrameTransition(transition: String, outcome: String) {
    AnalyticsNativeSdk.finishFrameTransition(transition, outcome)
  }

  // Lab mode: samples and windows only (`metrics` is iOS-only: Android always streams cpu + memory).
  // Lab mode: the app's marks/measures are forwarded as events (JS `performance.now()` is the `System.nanoTime()` clock the lab samples use).
  override fun configureLab(sampleIntervalMs: Double?, metrics: ReadableArray?) {
    AnalyticsNativeSdk.configureLab(sampleIntervalMs)
  }

  override fun labWindow(open: Boolean, maxMs: Double) {
    if (open) AnalyticsNativeSdk.labHoldFlush(maxMs) else AnalyticsNativeSdk.labReleaseFlush()
  }

  override fun labEvent(name: String, kind: String, startMs: Double, durationMs: Double) {
    AnalyticsNativeSdk.labEvent(name, kind, startMs, durationMs)
  }

  override fun isLabEnabled(): Boolean = AnalyticsNativeSdk.labEnabled(reactApplicationContext)

  override fun flushNow() {
    AnalyticsNativeSdk.flushNow(reactApplicationContext)
  }

  override fun readStoredPayloadFilesForDebug(promise: Promise) {
    try {
      val files = AnalyticsNativeSdk.readStoredPayloadFilesForDebug(reactApplicationContext)
      val result = Arguments.createMap().apply {
        putArray("current", toWritableArray(files.current))
        putArray("pending", toWritableArray(files.pending))
      }
      promise.resolve(result)
    } catch (error: Throwable) {
      promise.reject("debug_read_failed", "Failed to read stored payload files for debug.", error)
    }
  }

  private fun toWritableArray(files: List<DebugPayloadFile>): WritableArray {
    return Arguments.createArray().apply {
      files.forEach { file ->
        pushMap(
          Arguments.createMap().apply {
            putString("fileName", file.fileName)
            putString("content", file.content)
          }
        )
      }
    }
  }

  private external fun initHybrid(): HybridData

  private external fun install(
    jsRuntimePointer: Long,
    callInvokerHolder: CallInvokerHolderImpl
  )

  companion object {
    private const val TAG = "MargeloAnalyticsSdkModule"
    const val NAME = NativeMargeloAnalyticsSdkSpec.NAME
    private var didRegisterStartupMarkerListener: Boolean = false

    private val startupMarkerListener = ReactMarker.MarkerListener { name, _, _ ->
      when (name) {
        ReactMarkerConstants.APP_STARTUP_END,
        ReactMarkerConstants.CONTENT_APPEARED -> {
          AnalyticsNativeSdk.onReactNativeStartupMarker()
        }
        else -> Unit
      }
    }

    @Synchronized
    private fun registerStartupMarkerListenerIfNeeded() {
      if (didRegisterStartupMarkerListener) {
        return
      }
      try {
        ReactMarker.addListener(startupMarkerListener)
        didRegisterStartupMarkerListener = true
      } catch (error: Throwable) {
        AnalyticsLogger.e("$TAG failed to register ReactMarker startup listener.", error)
      }
    }

    init {
      JNIOnLoad.initializeNativeMargeloAnalyticsSdk()
      registerStartupMarkerListenerIfNeeded()
    }
  }
}
