package com.callstack.performanceanalytics.touch

import android.os.Handler
import android.os.Looper
import android.view.GestureDetector
import android.view.MotionEvent
import android.view.View
import com.callstack.performanceanalytics.AnalyticsLogger
import com.callstack.performanceanalytics.ManualPerformanceEntries
import com.callstack.performanceanalytics.PerformanceEntry
import kotlin.math.abs

/**
 * Gesture listener that uses a state machine + coalescing approach:
 * - onSingleTapUp: flushes any pending scroll, then immediately records a tap
 * - onScroll: sets pending gesture to "scroll" (does NOT record yet)
 * - onFling: updates direction from the fling (keeps type as "scroll")
 * - onUp (called from TouchTrackingWindowCallback on ACTION_UP): schedules
 *   a coalesced scroll emission after [SCROLL_COALESCE_MS].
 *
 * Coalescing: Rapid consecutive scroll gestures (finger-down-scroll-finger-up
 * cycles within 500ms) are merged into a single "scroll" event. The final
 * direction and view are used. This prevents flooding analytics with dozens of
 * events during continuous scrolling.
 */
internal class TouchGestureListener(
  private val fetchRootView: () -> View?
) : GestureDetector.SimpleOnGestureListener() {

  companion object {
    private const val SCROLL_COALESCE_MS = 500L
    private const val SCROLL_DEDUP_MS = 5000L
  }

  // Per-gesture state (reset on each ACTION_UP)
  private var pendingGestureType: String? = null
  private var pendingDirection: String? = null
  private var pendingX: Float = 0f
  private var pendingY: Float = 0f

  // Scroll coalescing state
  private val handler = Handler(Looper.getMainLooper())
  private var coalescedRunnable: Runnable? = null
  private var coalescedDirection: String? = null
  private var coalescedViewInfo: TouchedViewInfo? = null

  // Scroll deduplication: suppress a scroll event if the same view +
  // same direction was already emitted less than 5 seconds ago.
  private var lastScrollViewId: String? = null
  private var lastScrollDirection: String? = null
  private var lastScrollTimeMs: Long = 0L

  override fun onSingleTapUp(e: MotionEvent): Boolean {
    // Flush any pending coalesced scroll before recording the tap
    flushPendingScroll()

    val rootView = fetchRootView() ?: return false
    val touchedView = ViewIdentifier.findTouchedView(rootView, e.rawX, e.rawY) ?: return false
    val viewInfo = ViewIdentifier.identify(touchedView)
    recordEntry("tap", viewInfo, direction = null)
    return false
  }

  override fun onScroll(
    e1: MotionEvent?,
    e2: MotionEvent,
    distanceX: Float,
    distanceY: Float
  ): Boolean {
    if (pendingGestureType == null) {
      pendingGestureType = "scroll"
      pendingX = e1?.rawX ?: e2.rawX
      pendingY = e1?.rawY ?: e2.rawY
    }
    // Always update direction from latest movement
    pendingDirection = computeDirection(-distanceX, -distanceY)
    return false
  }

  override fun onFling(
    e1: MotionEvent?,
    e2: MotionEvent,
    velocityX: Float,
    velocityY: Float
  ): Boolean {
    // Keep as "scroll" — we don't distinguish swipe anymore.
    // Just update direction from the fling vector for better accuracy.
    pendingGestureType = "scroll"
    if (e1 != null) {
      pendingX = e1.rawX
      pendingY = e1.rawY
      pendingDirection = computeDirection(e2.rawX - e1.rawX, e2.rawY - e1.rawY)
    }
    return false
  }

  /**
   * Called on ACTION_UP / ACTION_CANCEL from the Window.Callback.
   * Instead of recording immediately, schedules a coalesced emission.
   * If another scroll gesture fires within [SCROLL_COALESCE_MS], the
   * timer resets and only the final event is emitted.
   */
  fun onUp() {
    val gestureType = pendingGestureType
    val direction = pendingDirection
    val x = pendingX
    val y = pendingY

    // Reset per-gesture state
    pendingGestureType = null
    pendingDirection = null
    pendingX = 0f
    pendingY = 0f

    if (gestureType == null) return

    val rootView = fetchRootView() ?: return

    // Find the scrollable container rather than the child view
    val targetView = ViewIdentifier.findScrollableView(rootView, x, y)
      ?: ViewIdentifier.findTouchedView(rootView, x, y)
      ?: return

    val viewInfo = ViewIdentifier.identify(targetView)

    // Cancel any previously scheduled emission and update coalesced state
    coalescedRunnable?.let { handler.removeCallbacks(it) }
    coalescedDirection = direction
    coalescedViewInfo = viewInfo

    val generation = TouchTracker.generation
    val runnable = Runnable {
      if (generation != TouchTracker.generation) return@Runnable
      val dir = coalescedDirection
      val info = coalescedViewInfo ?: return@Runnable

      // Clear coalesced state
      coalescedDirection = null
      coalescedViewInfo = null
      coalescedRunnable = null

      recordEntry("scroll", info, dir)
    }
    coalescedRunnable = runnable
    handler.postDelayed(runnable, SCROLL_COALESCE_MS)
  }

  /**
   * Immediately emit any pending coalesced scroll event.
   * Called before recording a tap so that event ordering is preserved.
   */
  private fun flushPendingScroll() {
    coalescedRunnable?.let {
      handler.removeCallbacks(it)
      it.run()
    }
  }

  private fun recordEntry(
    gestureType: String,
    viewInfo: TouchedViewInfo,
    direction: String?
  ) {
    if (!TouchTracker.enabled) return
    val now = System.currentTimeMillis()

    // Scroll deduplication: if the same view, same direction, and less than
    // 5s since the last recorded scroll → skip this event.
    if (gestureType == "scroll") {
      if (viewInfo.identifier == lastScrollViewId &&
        direction == lastScrollDirection &&
        (now - lastScrollTimeMs) < SCROLL_DEDUP_MS
      ) {
        AnalyticsLogger.d(
          "Touch deduped: scroll on ${viewInfo.identifier} direction=$direction " +
            "(last ${now - lastScrollTimeMs}ms ago)"
        )
        return
      }
      // Update last-scroll state for future dedup checks
      lastScrollViewId = viewInfo.identifier
      lastScrollDirection = direction
      lastScrollTimeMs = now
    }

    val dimensions = mutableMapOf(
      "touchGestureType" to gestureType,
      "touchViewIdentifier" to viewInfo.identifier,
      "touchViewClass" to viewInfo.className
    )
    if (direction != null) {
      dimensions["touchScrollDirection"] = direction
    }

    ManualPerformanceEntries.record(
      PerformanceEntry(
        name = "app.touch.$gestureType",
        entryType = "user_interaction",
        startTimeMs = now.toDouble(),
        durationMs = 0.0,
        dimensions = dimensions
      )
    )

    AnalyticsLogger.d(
      "Touch recorded: type=$gestureType view=${viewInfo.identifier} " +
        "class=${viewInfo.className}${direction?.let { " direction=$it" } ?: ""}"
    )
  }

  private fun computeDirection(dx: Float, dy: Float): String {
    return if (abs(dx) > abs(dy)) {
      if (dx > 0) "right" else "left"
    } else {
      if (dy > 0) "down" else "up"
    }
  }
}
