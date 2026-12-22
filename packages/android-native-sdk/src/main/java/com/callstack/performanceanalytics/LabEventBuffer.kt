package com.callstack.performanceanalytics

import org.json.JSONArray
import org.json.JSONObject

/**
 * The lab events waiting for the next batch, from every producer (mirrors the iOS `LabEventBuffer`). It holds the newest [capacity]; the
 * ones it dropped to do so are counted and reported with the batch, so the host can reject a window that is missing some.
 */
internal class LabEventBuffer(private val capacity: Int) {
  private val events = ArrayDeque<JSONObject>()
  private var lostCount = 0

  /** Device time (monotonic ms) of the first and the last dropped event. Producers run on different threads, so events are not strictly in time order. */
  private var lostFrom = 0.0
  private var lostTo = 0.0

  fun add(event: JSONObject) {
    if (events.size == capacity) recordLost(events.removeFirst().getDouble("tm"))
    events.addLast(event)
  }

  /** Moves everything since the last call into a batch: `events` and, when some were dropped, `lostEvents`. */
  fun moveTo(body: JSONObject) {
    if (events.isNotEmpty()) body.put("events", JSONArray(events))
    if (lostCount > 0) body.put("lostEvents", JSONObject().put("count", lostCount).put("from", lostFrom).put("to", lostTo))
    events.clear()
    lostCount = 0
  }

  private fun recordLost(tm: Double) {
    lostFrom = if (lostCount == 0) tm else minOf(lostFrom, tm)
    lostTo = if (lostCount == 0) tm else maxOf(lostTo, tm)
    lostCount += 1
  }
}
