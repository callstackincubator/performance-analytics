package com.callstack.performanceanalytics

/** Owned by the sampler queue. Only one data POST can leave the bounded buffers at a time. */
internal class LabWindow {
  enum class Post { SAMPLES, PING, DRAIN, RETRY }

  private var deadline: Double? = null
  private var hasOpened = false
  private var pending: Post? = null
  private var remaining = 0
  private var inFlight = false
  private var stale = false

  private var failed = false
  val recovering: Boolean get() = failed && hasOpened
  private var retries = 0
  private var deferredHold: Double? = null
  var retryBody: String? = null
    private set

  private val burstActive: Boolean get() = remaining > 0 || pending == Post.DRAIN
  val held: Boolean get() = deadline != null

  fun open(now: Double, maxMs: Double): Double {
    hasOpened = true
    failed = false
    deferredHold = null
    val duration = if (maxMs.isNaN()) 0.0 else maxMs.coerceIn(0.0, LabMode.MAX_HOLD_MS.toDouble())
    deadline = now + duration
    pending = null
    remaining = 0
    stale = inFlight
    return duration
  }

  /** An open acknowledgement must leave even while we suppress idle control reconnects. */
  fun deferControl(ack: Int?): Boolean = held && ack == null

  fun expired(now: Double): Boolean = deadline?.let { now >= it } ?: false

  fun close() {
    // A host close can follow automatic expiry while its drain is still pending.
    deadline = null
    if (failed || burstActive) return
    remaining = PINGS_PER_GROUP
    pending = Post.SAMPLES
    stale = inFlight
  }

  fun periodicFlush() {
    if (held || inFlight || pending != null) return
    // A failed window cannot drain, but a ping-only host must still be able to start the next one.
    pending = if (recovering) Post.PING else Post.SAMPLES
  }

  fun takePost(): Post? {
    if (held || inFlight) return null
    val post = if (retryBody != null) Post.RETRY else pending ?: return null
    inFlight = true
    pending = when (post) {
      Post.SAMPLES -> Post.PING
      Post.PING -> when {
        remaining == 0 -> null
        --remaining > 0 -> Post.PING
        else -> Post.DRAIN
      }
      Post.DRAIN -> null
      Post.RETRY -> pending
    }
    return post
  }

  /** A sticky ping hold starts after the final drain, never in the middle of its ping burst. */
  fun requestHold(ms: Double) {
    if (ms.isFinite() && ms > 0) deferredHold = ms
  }

  fun takeHold(): Double? {
    if (burstActive || inFlight || held) return null
    return deferredHold.also { deferredHold = null }
  }

  /** Keep the exact payload and reserve the in-flight slot throughout backoff. */
  fun retryDelayMs(body: String): Long? {
    if (retries == 2) {
      completePost()
      failed = true
      pending = null
      remaining = 0
      deferredHold = null
      return null
    }
    retryBody = body
    val delay = 100L shl retries
    retries += 1
    return delay
  }

  fun retryReady() {
    inFlight = false
  }

  /** A late reply frees capacity but its clock sample and hold belong to a previous window. */
  fun completePost(): Boolean {
    inFlight = false
    retryBody = null
    retries = 0
    val valid = !stale
    stale = false
    return valid
  }

  companion object {
    const val PINGS_PER_GROUP = 5
  }
}
