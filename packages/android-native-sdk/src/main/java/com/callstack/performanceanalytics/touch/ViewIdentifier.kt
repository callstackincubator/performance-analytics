package com.callstack.performanceanalytics.touch

import android.view.View
import android.view.ViewGroup
import android.widget.AbsListView
import android.widget.ScrollView
import androidx.core.view.ScrollingView

internal data class TouchedViewInfo(
  val identifier: String,
  val className: String
)

internal object ViewIdentifier {

  private const val MAX_DEPTH = 20

  /**
   * BFS through the view hierarchy to find the deepest visible view
   * whose bounds contain the given screen coordinates.
   */
  fun findTouchedView(rootView: View, x: Float, y: Float): View? {
    var bestMatch: View? = null
    val queue = ArrayDeque<Pair<View, Int>>()
    queue.add(rootView to 0)

    val coords = IntArray(2)

    while (queue.isNotEmpty()) {
      val (view, depth) = queue.removeFirst()
      if (depth > MAX_DEPTH) continue

      if (view.visibility != View.VISIBLE) continue

      view.getLocationOnScreen(coords)
      val vx = coords[0]
      val vy = coords[1]

      if (x < vx || x > vx + view.width || y < vy || y > vy + view.height) {
        continue
      }

      // Deeper views are more specific — always prefer them
      bestMatch = view

      if (view is ViewGroup) {
        for (i in 0 until view.childCount) {
          queue.add(view.getChildAt(i) to depth + 1)
        }
      }
    }

    return bestMatch
  }

  /**
   * BFS to find the first scrollable view at the given coordinates.
   * Returns early on the first scrollable match (closest to root).
   * Used for scroll/swipe gestures to attribute the event to the scroll container.
   */
  fun findScrollableView(rootView: View, x: Float, y: Float): View? {
    val queue = ArrayDeque<Pair<View, Int>>()
    queue.add(rootView to 0)

    val coords = IntArray(2)

    while (queue.isNotEmpty()) {
      val (view, depth) = queue.removeFirst()
      if (depth > MAX_DEPTH) continue

      if (view.visibility != View.VISIBLE) continue

      view.getLocationOnScreen(coords)
      val vx = coords[0]
      val vy = coords[1]

      if (x < vx || x > vx + view.width || y < vy || y > vy + view.height) {
        continue
      }

      if (isScrollableView(view)) {
        return view
      }

      if (view is ViewGroup) {
        for (i in 0 until view.childCount) {
          queue.add(view.getChildAt(i) to depth + 1)
        }
      }
    }

    return null
  }

  private fun isScrollableView(view: View): Boolean {
    return view is ScrollingView || view is AbsListView || view is ScrollView
  }

  /**
   * Identify a view by extracting the best available identifier.
   *
   * Priority: testID (RN) > resource ID name > contentDescription > class name
   */
  fun identify(view: View): TouchedViewInfo {
    val className = view.javaClass.simpleName

    val testId = getReactNativeTestId(view)
    if (testId != null) {
      return TouchedViewInfo(identifier = testId, className = className)
    }

    val resourceName = getResourceIdName(view)
    if (resourceName != null) {
      return TouchedViewInfo(identifier = resourceName, className = className)
    }

    val contentDesc = view.contentDescription?.toString()
    if (!contentDesc.isNullOrEmpty()) {
      return TouchedViewInfo(identifier = contentDesc, className = className)
    }

    return TouchedViewInfo(identifier = className, className = className)
  }

  /**
   * Try to get the React Native testID from the view's tag.
   * Returns null gracefully in non-RN apps where the resource doesn't exist.
   */
  private fun getReactNativeTestId(view: View): String? {
    return try {
      val resId = view.resources.getIdentifier("react_test_id", "id", view.context.packageName)
      if (resId != 0) {
        view.getTag(resId) as? String
      } else {
        null
      }
    } catch (_: Exception) {
      null
    }
  }

  private fun getResourceIdName(view: View): String? {
    if (view.id == View.NO_ID || view.id == 0) return null
    return try {
      view.resources.getResourceEntryName(view.id)
    } catch (_: Exception) {
      null
    }
  }
}
