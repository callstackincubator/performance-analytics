package com.callstack.performanceanalytics

import android.view.View
import android.view.ViewTreeObserver

object FirstDrawDoneListener {
  fun registerForNextDraw(view: View, callback: () -> Unit) {
    val listener = DrawListener(view, callback)
    view.addOnAttachStateChangeListener(listener)
    if (view.isAttachedToWindow) listener.onViewAttachedToWindow(view)
  }

  private class DrawListener(
    private val view: View,
    private val callback: () -> Unit
  ) : View.OnAttachStateChangeListener, ViewTreeObserver.OnDrawListener, Runnable {
    private var posted = false

    override fun onViewAttachedToWindow(view: View) {
      view.viewTreeObserver.addOnDrawListener(this)
      view.invalidate()
    }

    override fun onViewDetachedFromWindow(view: View) {
      view.viewTreeObserver.removeOnDrawListener(this)
      view.removeCallbacks(this)
      posted = false
    }

    override fun onDraw() {
      if (posted || !view.isShown || view.windowVisibility != View.VISIBLE) return
      posted = true
      view.post(this)
    }

    override fun run() {
      view.viewTreeObserver.removeOnDrawListener(this)
      view.removeOnAttachStateChangeListener(this)
      callback()
    }
  }
}
