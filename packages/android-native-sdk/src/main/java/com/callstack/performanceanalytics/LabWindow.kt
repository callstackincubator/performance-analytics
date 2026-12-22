package com.callstack.performanceanalytics

/** Owned by the sampler queue. Only one data POST can leave the bounded buffers at a time. */
internal class LabWindow {
  enum class Post { SAMPLES, PING, DRAIN, RETRY }

  private var deadline: Double? = null
  private var pending: Post? = null
  private var remaining = 0
  private var inFlight = false
  private var stale = false

  /** The last window lost a batch: its close must not acknowledge a drain. Cleared by the next `open`. */
  private var failed = false
  private var retries = 0
  var retryBody: String? = null
    private set

  private val burstActive: Boolean get() = remaining > 0 || pending == Post.DRAIN
  val held: Boolean get() = deadline != null

  fun open(now: Double, maxMs: Double): Double {
    failed = false
    val duration = if (maxMs.isNaN()) 0.0 else maxMs.coerceIn(0.0, LabMode.MAX_HOLD_MS.toDouble())
    deadline = now + duration
    pending = null
    remaining = 0
    stale = inFlight || retryBody != null
    return duration
  }

  fun expired(now: Double): Boolean = deadline?.let { now >= it } ?: false

  fun close() {
    // A host close can follow automatic expiry while its drain is still pending.
    deadline = null
    if (failed || burstActive) return
    remaining = PINGS_PER_GROUP
    pending = Post.SAMPLES
  }

  fun periodicFlush() {
    if (held || inFlight || pending != null) return
    pending = Post.SAMPLES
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

  /** Keep the exact payload and reserve the in-flight slot throughout backoff. */
  fun retryDelayMs(body: String): Long? {
    if (retries == RETRY_DELAYS_MS.size) {
      if (!completePost()) return null
      failed = true
      pending = null
      remaining = 0
      return null
    }
    retryBody = body
    val delay = RETRY_DELAYS_MS[retries]
    retries += 1
    return delay
  }

  fun retryReady() {
    inFlight = false
  }

  /** A late reply frees capacity but its clock sample belongs to a previous window. */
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
    private val RETRY_DELAYS_MS = listOf(100L, 200L)

    /** The longest one batch can take to arrive: every attempt times out but the last one succeeds just in time. */
    fun deliveryMs(postTimeoutMs: Long): Long = (RETRY_DELAYS_MS.size + 1) * postTimeoutMs + RETRY_DELAYS_MS.sum()
  }
}
