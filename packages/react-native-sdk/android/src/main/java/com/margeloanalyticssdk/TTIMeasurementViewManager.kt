package com.margeloanalyticssdk

import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.module.annotations.ReactModule
import com.facebook.react.uimanager.SimpleViewManager
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.UIManagerHelper
import com.facebook.react.uimanager.events.Event
import com.margelo.analytics.nativecore.TTIMeasurementView

@ReactModule(name = TTIMeasurementViewManager.NAME)
class TTIMeasurementViewManager : SimpleViewManager<TTIMeasurementView>() {

  override fun getName() = NAME

  override fun createViewInstance(reactContext: ThemedReactContext): TTIMeasurementView {
    val view = TTIMeasurementView(reactContext)
    view.setOnMeasurementListener { v, ttiTimestamp, ttiDuration ->
      val surfaceId = UIManagerHelper.getSurfaceId(v)
      val eventDispatcher = UIManagerHelper.getEventDispatcherForReactTag(
        v.context as ReactContext, v.id
      )
      eventDispatcher?.dispatchEvent(
        TTIMeasuredEvent(surfaceId, v.id, ttiTimestamp, ttiDuration)
      )
    }
    return view
  }

  private class TTIMeasuredEvent(
    surfaceId: Int,
    viewId: Int,
    private val ttiTimestamp: Double,
    private val ttiDuration: Double
  ) : Event<TTIMeasuredEvent>(surfaceId, viewId) {
    override fun getEventName() = "topTTIMeasured"

    override fun getEventData() = Arguments.createMap().apply {
      putDouble("timestampMs", ttiTimestamp)
      putDouble("ttiDurationMs", ttiDuration)
    }
  }

  companion object {
    const val NAME = "TTIMeasurementView"
  }
}
