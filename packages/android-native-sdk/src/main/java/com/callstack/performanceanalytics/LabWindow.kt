package com.callstack.performanceanalytics

/** Owned by the sampler queue. Only one data POST can leave the bounded buffers at a time. */
internal class LabWindow {
  enum class Post { SAMPLES, PING, DRAIN }

  private var deadline: Double? = null
  private var continuous = true
  private var pending: Post? = null
  private var remaining = 0
  private var inFlight = false
  private var stale = false

  val held: Boolean get() = deadline != null

  fun open(now: Double, maxMs: Double): Double {
    continuous = false
    val duration = if (maxMs.isNaN()) 0.0 else maxMs.coerceIn(0.0, LabMode.MAX_HOLD_MS.toDouble())
    deadline = now + duration
    pending = null
    remaining = 0
    stale = inFlight
    return duration
  }

  fun expired(now: Double): Boolean = deadline?.let { now >= it } ?: false

  fun close() {
    // A host close can follow automatic expiry while its drain is still pending.
    if (remaining > 0 || pending == Post.DRAIN) return
    deadline = null
    remaining = PINGS_PER_GROUP
    pending = Post.SAMPLES
    stale = inFlight
  }

  fun periodicFlush() {
    if (!held && !inFlight && pending == null) pending = Post.SAMPLES
  }

  fun takePost(): Post? {
    if (held || inFlight) return null
    val post = pending ?: return null
    inFlight = true
    pending = when (post) {
      Post.SAMPLES -> if (remaining > 0 || continuous) Post.PING else null
      Post.PING -> when {
        remaining == 0 -> null
        --remaining > 0 -> Post.PING
        else -> Post.DRAIN
      }
      Post.DRAIN -> null
    }
    return post
  }

  /** A late reply frees capacity but its clock sample and hold belong to a previous window. */
  fun completePost(): Boolean {
    inFlight = false
    val valid = !stale
    stale = false
    return valid
  }

  companion object {
    const val PINGS_PER_GROUP = 5
  }
}
