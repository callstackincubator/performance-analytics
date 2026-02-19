package com.margeloanalyticssdk

import androidx.annotation.Keep
import com.facebook.jni.HybridData
import com.facebook.proguard.annotations.DoNotStrip
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactMarker
import com.facebook.react.bridge.ReactMarkerConstants
import com.facebook.react.bridge.WritableArray
import com.facebook.react.common.annotations.FrameworkAPI
import com.facebook.react.turbomodule.core.CallInvokerHolderImpl
import com.margelo.analytics.nativecore.AnalyticsNativeConfig
import com.margelo.analytics.nativecore.AnalyticsLogger
import com.margelo.analytics.nativecore.DebugPayloadFile
import com.margelo.analytics.nativecore.AnalyticsNativeSdk

@DoNotStrip
@Keep
@OptIn(FrameworkAPI::class)
@Suppress("KotlinJniMissingFunction")
class MargeloAnalyticsSdkModule(reactContext: ReactApplicationContext) :
  NativeMargeloAnalyticsSdkSpec(reactContext) {

  @Suppress("unused")
  private val mHybridData: HybridData = initHybrid()
  private var didInstallCppBindings = false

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
    apiToken: String,
    sampleIntervalMs: Double,
    enableBackgroundSampling: Boolean
  ) {
    installCppBindingsIfNeeded()
    AnalyticsNativeSdk.setRuntimeMetricsProvider(ReactNativeRuntimeMetricsProvider)

    AnalyticsNativeSdk.setup(
      context = reactApplicationContext,
      config = AnalyticsNativeConfig(
        apiToken = apiToken,
        sampleIntervalMs = sampleIntervalMs.toLong(),
        enableBackgroundSampling = enableBackgroundSampling
      )
    )
  }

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
