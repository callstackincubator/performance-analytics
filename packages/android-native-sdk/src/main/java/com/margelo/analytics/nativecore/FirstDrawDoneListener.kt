package com.margelo.analytics.nativecore

import android.view.View
import android.view.ViewTreeObserver

object FirstDrawDoneListener {
  fun registerForNextDraw(view: View, callback: () -> Unit) {
    val listener = object : ViewTreeObserver.OnDrawListener {
      var invoked = false

      override fun onDraw() {
        if (invoked) return
        invoked = true
        callback()
        view.post {
          if (view.viewTreeObserver.isAlive) {
            view.viewTreeObserver.removeOnDrawListener(this)
          }
        }
      }
    }
    view.viewTreeObserver.addOnDrawListener(listener)
  }
}
