package com.margeloanalyticssdk

import android.view.ViewGroup
import androidx.annotation.Keep
import com.facebook.jni.HybridData
import com.facebook.proguard.annotations.DoNotStrip
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactMarker
import com.facebook.react.bridge.ReactMarkerConstants
import com.facebook.react.bridge.UIManager
import com.facebook.react.bridge.UIManagerListener
import com.facebook.react.bridge.WritableArray
import com.facebook.react.common.annotations.FrameworkAPI
import com.facebook.react.common.annotations.UnstableReactNativeAPI
import com.facebook.react.fabric.FabricUIManager
import com.facebook.react.turbomodule.core.CallInvokerHolderImpl
import com.facebook.react.uimanager.UIManagerHelper
import com.facebook.react.uimanager.common.UIManagerType
import com.margelo.analytics.nativecore.AnalyticsNativeConfig
import com.margelo.analytics.nativecore.AnalyticsLogger
import com.margelo.analytics.nativecore.AnalyticsNativeSdk
import com.margelo.analytics.nativecore.DebugPayloadFile
import com.margelo.analytics.nativecore.TTIMeasurementView

@DoNotStrip
@Keep
@OptIn(FrameworkAPI::class, UnstableReactNativeAPI::class)
@Suppress("KotlinJniMissingFunction")
class MargeloAnalyticsSdkModule(reactContext: ReactApplicationContext) :
  NativeMargeloAnalyticsSdkSpec(reactContext) {

  @Suppress("unused")
  private val mHybridData: HybridData = initHybrid()
  private var didInstallCppBindings = false
  private var didRegisterAutoTTIListener = false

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
    autoInjectTTI: Boolean,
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
      autoInjectTTI = false,
      enableTouchTracking = enableTouchTracking
    )
    AnalyticsNativeSdk.setup(context = reactApplicationContext, config = nativeConfig)

    if (autoInjectTTI) {
      registerAutoTTIListenerIfNeeded()
    }
  }

  @Suppress("DEPRECATION")
  private fun registerAutoTTIListenerIfNeeded() {
    if (didRegisterAutoTTIListener || AnalyticsNativeSdk.ttiCaptured) return
    didRegisterAutoTTIListener = true

    @Suppress("OPT_IN_USAGE")
    val uiManager = try {
      UIManagerHelper.getUIManager(
        reactApplicationContext, UIManagerType.FABRIC
      ) as? FabricUIManager
    } catch (e: Throwable) {
      AnalyticsLogger.w("Auto-TTI: Failed to get FabricUIManager: ${e.message}")
      null
    }

    if (uiManager == null) {
      AnalyticsLogger.w("Auto-TTI: FabricUIManager not available.")
      return
    }

    @Suppress("OPT_IN_USAGE")
    uiManager.addUIManagerEventListener(object : UIManagerListener {
      override fun didDispatchMountItems(uiManager: UIManager) {}
      override fun didMountItems(uiManager: UIManager) {}
      override fun willMountItems(uiManager: UIManager) {
        (uiManager as? FabricUIManager)?.removeUIManagerEventListener(this)
        injectAutoTTIView()
      }
      override fun didScheduleMountItems(uiManager: UIManager) {}
      override fun willDispatchViewUpdates(uiManager: UIManager) {}
    })
  }

  private fun injectAutoTTIView() {
    if (AnalyticsNativeSdk.ttiCaptured) return
    val activity = reactApplicationContext.currentActivity ?: return
    val decorView = activity.window?.decorView as? ViewGroup ?: return
    val ttiView = TTIMeasurementView(activity)
    ttiView.layoutParams = ViewGroup.LayoutParams(0, 0)
    ttiView.isAutoInjected = true
    ttiView.ttiSource = "auto-rn"
    ttiView.setOnMeasurementListener { _, _, _ ->
      AnalyticsLogger.w(
        "TTI was automatically measured. For more accurate results, " +
          "place TTIMeasurementView manually in your view hierarchy. " +
          "See: https://docs.margelo.com/analytics/tti"
      )
    }
    decorView.addView(ttiView)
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
