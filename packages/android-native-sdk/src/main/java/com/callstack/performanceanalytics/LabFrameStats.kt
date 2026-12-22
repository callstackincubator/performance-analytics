package com.callstack.performanceanalytics

import java.util.Locale

/**
 * Frames committed since the last lab tick, summed (mirrors the iOS `LabFrameStats`). `FrameCollector` feeds it one `FrameMetrics`
 * frame at a time; `LabSink` drains it on every sample tick into an `app.frames` event, so the host can window the counts by an
 * iteration's t0..t1 without a per-frame event (up to 120 per second) crossing the wire.
 *
 * A frame is late when its `TOTAL_DURATION` exceeds its deadline (`FrameMetrics.DEADLINE` on API 31+, the refresh-rate budget before).
 * `hitchMs` is the sum of how far late frames overran that deadline: FrameMetrics has no presentation time, so the overrun is the
 * time lost to the miss (iOS measures presentation time lost; the two agree to within a frame on a single drop).
 * `lost` counts the frame reports the system discarded because the listener fell behind: those frames are in no other count.
 */
internal class LabFrameStats {
  private var frames = 0
  private var late = 0
  private var overrunMs = 0.0
  private var worstOverrunMs = 0.0
  private var lost = 0

  /** `durationNs` and `deadlineNs` as `FrameMetrics` reports them. A frame with no deadline is not counted (it cannot be judged). */
  @Synchronized
  fun record(durationNs: Long, deadlineNs: Long) {
    if (durationNs < 0 || deadlineNs <= 0) return
    frames += 1
    if (durationNs > deadlineNs) {
      late += 1
      val over = (durationNs - deadlineNs) / 1e6
      overrunMs += over
      if (over > worstOverrunMs) worstOverrunMs = over
    }
  }

  @Synchronized
  fun recordLost(reports: Int) {
    lost += reports
  }

  /** The `detail` of an `app.frames` event (strings, as every lab event detail is). Resets the counters; null when no frame was committed or lost. */
  @Synchronized
  fun takeDetail(): Map<String, String>? {
    if (frames == 0 && lost == 0) return null
    fun ms(v: Double) = String.format(Locale.US, "%.3f", v)
    val detail = mapOf(
      "frames" to frames.toString(),
      "late" to late.toString(),
      "hitchMs" to ms(overrunMs),
      "overrunMs" to ms(overrunMs),
      "worstOverrunMs" to ms(worstOverrunMs),
      "lost" to lost.toString(),
    )
    frames = 0
    late = 0
    overrunMs = 0.0
    worstOverrunMs = 0.0
    lost = 0
    return detail
  }
}
