package com.margeloanalyticssdk

import androidx.annotation.Keep
import com.facebook.jni.HybridData
import com.facebook.proguard.annotations.DoNotStrip
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.common.annotations.FrameworkAPI
import com.facebook.react.turbomodule.core.CallInvokerHolderImpl
import com.margelo.analytics.nativecore.AnalyticsNativeConfig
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

  private external fun initHybrid(): HybridData

  private external fun install(
    jsRuntimePointer: Long,
    callInvokerHolder: CallInvokerHolderImpl
  )

  companion object {
    const val NAME = NativeMargeloAnalyticsSdkSpec.NAME

    init {
      JNIOnLoad.initializeNativeMargeloAnalyticsSdk()
    }
  }
}
