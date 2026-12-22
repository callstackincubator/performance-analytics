package com.callstack.performanceanalytics

import org.json.JSONArray
import org.json.JSONObject

/**
 * The lab events waiting for the next batch, from every producer (mirrors the iOS `LabEventBuffer`). It holds the newest [capacity].
 * Events that never reach the host, because the buffer was full or their batch could not be delivered, are counted and reported with a
 * later batch, so the host can reject a window that is missing some.
 */
internal class LabEventBuffer(private val capacity: Int) {
  /** Lost events: how many, and the device time (monotonic ms) of the first and the last. */
  private class Lost(val count: Int, val from: Double, val to: Double) {
    operator fun plus(other: Lost?) =
      if (other == null) this else Lost(count + other.count, minOf(from, other.from), maxOf(to, other.to))
  }

  private val events = ArrayDeque<JSONObject>()
  private var lost: Lost? = null

  /** What the host misses if the batch being sent never arrives. One batch is sent at a time ([LabWindow]). */
  private var sending: Lost? = null

  fun add(event: JSONObject) {
    if (events.size == capacity) lost = lostOne(events.removeFirst()) + lost
    events.addLast(event)
  }

  /** Moves everything since the last call into a batch: `events` and, when some were lost, `lostEvents`. */
  fun moveTo(body: JSONObject) {
    if (events.isNotEmpty()) body.put("events", JSONArray(events))
    lost?.let { body.put("lostEvents", JSONObject().put("count", it.count).put("from", it.from).put("to", it.to)) }
    sending = events.fold(lost) { sum, event -> lostOne(event) + sum }
    events.clear()
    lost = null
  }

  /** The batch of the last [moveTo] was given up. */
  fun batchLost() {
    lost = sending?.plus(lost) ?: lost
    sending = null
  }

  /** Producers run on different threads, so events are not strictly in time order. */
  private fun lostOne(event: JSONObject): Lost = event.getDouble("tm").let { Lost(1, it, it) }
}
