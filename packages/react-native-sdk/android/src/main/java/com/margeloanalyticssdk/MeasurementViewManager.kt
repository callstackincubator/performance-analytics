package com.margeloanalyticssdk

import com.facebook.react.bridge.Arguments
import com.facebook.react.module.annotations.ReactModule
import com.facebook.react.uimanager.SimpleViewManager
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.UIManagerHelper
import com.facebook.react.uimanager.events.Event
import com.margelo.analytics.nativecore.MeasurementView

@ReactModule(name = MeasurementViewManager.NAME)
class MeasurementViewManager : SimpleViewManager<MeasurementView>() {

  override fun getName() = NAME

  override fun createViewInstance(reactContext: ThemedReactContext): MeasurementView {
    val view = MeasurementView(reactContext)
    view.onFirstDrawnFinished = { timestampMs ->
      val surfaceId = UIManagerHelper.getSurfaceId(view)
      val eventDispatcher = UIManagerHelper.getEventDispatcherForReactTag(
        reactContext, view.id
      )
      val event = FirstDrawnFinishedEvent(surfaceId, view.id, timestampMs)
      eventDispatcher?.dispatchEvent(event)
    }
    return view
  }

  override fun getExportedCustomDirectEventTypeConstants(): Map<String, Any> {
    val event = mapOf("registrationName" to "onFirstDrawnFinished")
    return mapOf("topFirstDrawnFinished" to event)
  }

  private class FirstDrawnFinishedEvent(
    surfaceId: Int,
    viewId: Int,
    private val drawTimestampMs: Double
  ) : Event<FirstDrawnFinishedEvent>(surfaceId, viewId) {
    override fun getEventName() = "topFirstDrawnFinished"

    override fun getEventData() = Arguments.createMap().apply {
      putDouble("timestampMs", drawTimestampMs)
    }
  }

  companion object {
    const val NAME = "MeasurementView"
  }
}
