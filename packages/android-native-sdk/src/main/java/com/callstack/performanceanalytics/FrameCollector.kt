package com.callstack.performanceanalytics

import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.view.FrameMetrics
import android.view.Window

/** One timing stream per resumed window. Navigation markers and frame timestamps use CLOCK_MONOTONIC. */
internal object FrameCollector {
  private val main = Handler(Looper.getMainLooper())
  private class Stream {
    var lastFrameStart = System.nanoTime()
    lateinit var listener: Window.OnFrameMetricsAvailableListener
  }

  private val windows = mutableMapOf<Window, Stream>()
  private val streams = mutableSetOf<Stream>()
  private val scopes = mutableListOf(Scope(Long.MIN_VALUE, "", "unknown", "", ""))
  private val outcomes = mutableListOf<MetricSample>()
  private var handler: Handler? = null
  @Volatile private var enabled = false

  /** Frames since the last lab tick; drained by `LabSink` into an `app.frames` event. */
  internal val labStats = LabFrameStats()

  /** Set by `LabSink.start`; until then frames are not summed into [labStats], so a normal build does no lab work per frame. */
  @Volatile
  internal var labEnabled = false

  private class Scope(
    val since: Long,
    val screen: String,
    val phase: String,
    val from: String,
    val transition: String,
  ) {
    var total = 0L
    var late = 0L
    var duration = 0L
    var lateDuration = 0L
    var overrun = 0L
    var lostReports = 0L
  }

  fun disable() {
    enabled = false
    main.post {
      enabled = false
      val attached = windows.keys.toList()
      for (window in attached) detach(window)
      synchronized(this) {
        streams.clear()
        scopes.clear()
        val empty = Scope(Long.MIN_VALUE, "", "unknown", "", "")
        scopes.add(empty)
        outcomes.clear()
      }
    }
  }

  fun enable() {
    main.post {
      if (!enabled) {
        enabled = true
        for (activity in AutoLifecycleCallbacks.resumedActivities) attach(activity.window)
      }
    }
  }

  fun attach(window: Window) {
    if (!enabled || windows.containsKey(window)) return
    var receiver = handler
    if (receiver == null) {
      val thread = HandlerThread("Callstack PerformanceAnalytics frames")
      thread.start()
      receiver = Handler(thread.looper)
      handler = receiver
    }
    val stream = Stream()
    stream.listener = Window.OnFrameMetricsAvailableListener { source, metrics, dropped ->
      val firstDraw = metrics.getMetric(FrameMetrics.FIRST_DRAW_FRAME)
      val duration = metrics.getMetric(FrameMetrics.TOTAL_DURATION)
      val frameStart = if (Build.VERSION.SDK_INT >= 26) {
        metrics.getMetric(FrameMetrics.INTENDED_VSYNC_TIMESTAMP)
      } else {
        // These releases expose durations but no frame timestamp.
        System.nanoTime() - duration
      }
      val deadline = if (Build.VERSION.SDK_INT >= 31) {
        metrics.getMetric(FrameMetrics.DEADLINE)
      } else {
        val hz = source.decorView.display?.refreshRate ?: 0f
        if (hz > 0) (1_000_000_000.0 / hz).toLong() else 0L
      }
      record(stream, frameStart, duration, deadline, firstDraw == 1L, dropped)
    }
    windows[window] = stream
    synchronized(this) { streams.add(stream) }
    window.addOnFrameMetricsAvailableListener(stream.listener, receiver)
  }

  fun detach(window: Window) {
    val stream = windows.remove(window) ?: return
    window.removeOnFrameMetricsAvailableListener(stream.listener)
    handler?.post {
      synchronized(this) { streams.remove(stream) }
      AnalyticsNativeSdk.onFrameListenerDrained()
    }
    if (windows.isEmpty()) {
      handler?.looper?.quitSafely()
      handler = null
    }
  }

  @Synchronized
  fun mark(screen: String, phase: String, from: String, transition: String) {
    if (!enabled || labEnabled) return
    val previous = scopes.last()
    if (previous.screen == screen && previous.phase == phase &&
        previous.from == from && previous.transition == transition) return
    scopes.add(Scope(System.nanoTime(), screen, phase, from, transition))
  }

  @Synchronized
  fun finish(transition: String, outcome: String) {
    if (!enabled || labEnabled) return
    val dimensions = mapOf("transitionId" to transition, "outcome" to outcome)
    outcomes.add(MetricSample("navigationTransition", System.currentTimeMillis(), emptyMap(), dimensions))
  }

  @Synchronized
  private fun record(stream: Stream, start: Long, duration: Long, deadline: Long, firstDraw: Boolean, dropped: Int) {
    if (!enabled || stream !in streams) return
    if (labEnabled) {
      labStats.recordLost(dropped)
      if (!firstDraw) labStats.record(duration, deadline)
      return
    }
    stream.lastFrameStart = maxOf(stream.lastFrameStart, start)
    var index = scopes.lastIndex
    while (index > 0 && scopes[index].since > start) index--
    val scope = scopes[index]
    scope.lostReports += dropped
    if (firstDraw || duration < 0 || deadline <= 0) return
    scope.total++
    scope.duration += duration
    if (duration > deadline) {
      scope.late++
      scope.lateDuration += duration
      scope.overrun += duration - deadline
    }
  }

  @Synchronized
  fun drain(timestamp: Long): List<MetricSample> {
    val samples = ArrayList<MetricSample>(outcomes)
    outcomes.clear()
    for (scope in scopes) {
      if (scope.total == 0L && scope.lostReports == 0L) continue
      val metrics = mapOf(
        "totalFrameCount" to scope.total.toDouble(),
        "jankFrameCount" to scope.late.toDouble(),
        "totalFrameTimeMs" to scope.duration / 1e6,
        "jankFrameTimeMs" to scope.lateDuration / 1e6,
        "frameDeadlineOverrunMs" to scope.overrun / 1e6,
        "droppedFrameReportCount" to scope.lostReports.toDouble(),
      )
      val dimensions = mutableMapOf("phase" to scope.phase)
      dimensions["frameTimingSource"] = if (Build.VERSION.SDK_INT >= 31) "androidDeadline" else "androidRefreshBudget"
      if (scope.screen.isNotEmpty()) dimensions["screen"] = scope.screen
      if (scope.from.isNotEmpty()) dimensions["fromScreen"] = scope.from
      if (scope.transition.isNotEmpty()) dimensions["transitionId"] = scope.transition
      samples.add(MetricSample("frames", timestamp, metrics, dimensions))
      scope.total = 0
      scope.late = 0
      scope.duration = 0
      scope.lateDuration = 0
      scope.overrun = 0
      scope.lostReports = 0
    }
    // Keep boundaries that a window's asynchronous frame reports can still refer to.
    val watermark = streams.minOfOrNull { it.lastFrameStart } ?: Long.MAX_VALUE
    val keep = scopes.indexOfLast { it.since <= watermark }
    if (keep > 0) scopes.subList(0, keep).clear()
    return samples
  }
}
