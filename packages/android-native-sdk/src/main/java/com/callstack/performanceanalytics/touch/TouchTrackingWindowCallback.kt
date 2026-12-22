package com.callstack.performanceanalytics.touch

import android.view.ActionMode
import android.view.KeyEvent
import android.view.Menu
import android.view.MenuItem
import android.view.MotionEvent
import android.view.SearchEvent
import android.view.View
import android.view.Window
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import androidx.core.view.GestureDetectorCompat

/**
 * Window.Callback wrapper that intercepts touch events for analytics tracking.
 * Delegates all methods to the original callback, only adding gesture detection
 * in dispatchTouchEvent.
 */
internal class TouchTrackingWindowCallback(
  private val delegate: Window.Callback,
  private val gestureDetector: GestureDetectorCompat,
  private val gestureListener: TouchGestureListener
) : Window.Callback {

  override fun dispatchTouchEvent(event: MotionEvent?): Boolean {
    if (TouchTracker.enabled && event != null) {
      gestureDetector.onTouchEvent(event)
      if (event.actionMasked == MotionEvent.ACTION_UP ||
        event.actionMasked == MotionEvent.ACTION_CANCEL
      ) {
        gestureListener.onUp()
      }
    }
    return delegate.dispatchTouchEvent(event)
  }

  // --- Delegate all other Window.Callback methods ---

  override fun dispatchKeyEvent(event: KeyEvent?): Boolean = delegate.dispatchKeyEvent(event)

  override fun dispatchKeyShortcutEvent(event: KeyEvent?): Boolean =
    delegate.dispatchKeyShortcutEvent(event)

  override fun dispatchTrackballEvent(event: MotionEvent?): Boolean =
    delegate.dispatchTrackballEvent(event)

  override fun dispatchGenericMotionEvent(event: MotionEvent?): Boolean =
    delegate.dispatchGenericMotionEvent(event)

  override fun dispatchPopulateAccessibilityEvent(event: AccessibilityEvent?): Boolean =
    delegate.dispatchPopulateAccessibilityEvent(event)

  override fun onCreatePanelView(featureId: Int): View? =
    delegate.onCreatePanelView(featureId)

  override fun onCreatePanelMenu(featureId: Int, menu: Menu): Boolean =
    delegate.onCreatePanelMenu(featureId, menu)

  override fun onPreparePanel(featureId: Int, view: View?, menu: Menu): Boolean =
    delegate.onPreparePanel(featureId, view, menu)

  override fun onMenuOpened(featureId: Int, menu: Menu): Boolean =
    delegate.onMenuOpened(featureId, menu)

  override fun onMenuItemSelected(featureId: Int, item: MenuItem): Boolean =
    delegate.onMenuItemSelected(featureId, item)

  override fun onWindowAttributesChanged(attrs: WindowManager.LayoutParams?) =
    delegate.onWindowAttributesChanged(attrs)

  override fun onContentChanged() = delegate.onContentChanged()

  override fun onWindowFocusChanged(hasFocus: Boolean) =
    delegate.onWindowFocusChanged(hasFocus)

  override fun onAttachedToWindow() = delegate.onAttachedToWindow()

  override fun onDetachedFromWindow() = delegate.onDetachedFromWindow()

  override fun onPanelClosed(featureId: Int, menu: Menu) =
    delegate.onPanelClosed(featureId, menu)

  override fun onSearchRequested(): Boolean = delegate.onSearchRequested()

  override fun onSearchRequested(searchEvent: SearchEvent?): Boolean =
    delegate.onSearchRequested(searchEvent)

  override fun onWindowStartingActionMode(callback: ActionMode.Callback?): ActionMode? =
    delegate.onWindowStartingActionMode(callback)

  override fun onWindowStartingActionMode(
    callback: ActionMode.Callback?,
    type: Int
  ): ActionMode? = delegate.onWindowStartingActionMode(callback, type)

  override fun onActionModeStarted(mode: ActionMode?) = delegate.onActionModeStarted(mode)

  override fun onActionModeFinished(mode: ActionMode?) = delegate.onActionModeFinished(mode)
}
