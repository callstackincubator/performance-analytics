# Plan: Cold vs Warm App Start Tracking (Android)

## Goal
Track cold vs warm app start using process creation time from `/proc/self/stat`, first activity creation time, and the existing React Native startup-end marker. Emit startup duration and start type alongside the existing startup metrics.

## Key Insight: Clock Domain
All timestamps will use `SystemClock.elapsedRealtime()` (ms since boot, including suspend). This is the natural domain for `/proc/self/stat` field 22 (`starttime` = clock ticks since boot), and we'll capture activity-created and JS-loaded times in the same domain so durations are accurate.

## Changes (3 existing files, 0 new files)

### 1. `MetricsCollector.kt` — Extract process start time

- Add `starttime` (field 22 = index 19 after stripping `pid (comm)`) to `ProcSelfStatSnapshot`
- Add a new public method `getProcessStartElapsedRealtimeMs()`:
  - Reads `/proc/self/stat` (same file already read for CPU)
  - Parses `starttime` via `parseProcSelfStat()`
  - Converts: `starttime_ticks / clockTicksPerSecond * 1000.0` → elapsed realtime ms
  - Returns the value, or `0.0` on failure

### 2. `AutoLifecycleCallbacks.kt` — Capture first activity creation time and name

- Add a `@Volatile` field `firstActivityCreatedElapsedMs: Long = 0L`
- In `onActivityCreated()`: on the **first** call only, capture `SystemClock.elapsedRealtime()` and the activity's class name (`activity.javaClass.name`), then forward both to `AnalyticsNativeSdk.onFirstActivityCreated(timestamp, activityName)`

### 3. `AnalyticsNativeSdk.kt` — Cold/warm logic + metric emission

**New fields (under `lock`):**
- `processStartElapsedMs: Double = 0.0`
- `firstActivityCreatedElapsedMs: Double = 0.0`
- `firstActivityName: String? = null`
- `jsStartupEndElapsedMs: Double = 0.0`

**`onEarlyInit()`** — after existing logic, compute and store `processStartElapsedMs` via `MetricsCollector.getProcessStartElapsedRealtimeMs()`.

**New method `onFirstActivityCreated(elapsedRealtimeMs: Long, activityName: String)`** — stores `firstActivityCreatedElapsedMs` and `firstActivityName` (once), then calls `recordAppStartIfReady()`.

**`onReactNativeStartupMarker()`** — additionally capture `SystemClock.elapsedRealtime()` into `jsStartupEndElapsedMs` (once), then call `recordAppStartIfReady()`.

**New private method `recordAppStartIfReady()`:**
- Guard: all three timestamps must be > 0 and not already recorded (new flag `didRecordAppStart`)
- Determine cold vs warm:
  - `gapMs = firstActivityCreatedElapsedMs - processStartElapsedMs`
  - Cold if `gapMs <= 3000`, warm otherwise
- Compute:
  - `startTimeMs` = `processStartElapsedMs` (cold) or `firstActivityCreatedElapsedMs` (warm)
  - `durationMs` = `jsStartupEndElapsedMs - startTimeMs`
- Record a `MetricSample(type = "startup")` with metrics:
  - `appStartDurationMs` — the total cold/warm start duration
  - `appStartProcessCreationElapsedMs` — raw process start (for debugging)
  - `appStartFirstActivityCreatedElapsedMs` — raw activity created time
  - `appStartJsLoadedElapsedMs` — raw JS loaded time
- And dimensions:
  - `appStartType` → `"cold"` or `"warm"`
  - `appStartActivityName` → the fully-qualified class name of the first activity (e.g. `com.example.MainActivity`)

This is recorded as a **separate** startup sample (type `"startup"`, same as the existing RN startup timing sample) rather than merging into the RN startup timing map, because:
- The RN startup timing flows through C++ → JNI → `RuntimeMetricsProvider` — augmenting that pipeline would be invasive
- A separate sample with distinct metric keys keeps the two concerns cleanly separated
- Both samples share `type = "startup"` so they're grouped in the same category

## Data Flow Summary

```
Process forked (OS)
  └─ /proc/self/stat field 22 → processStartElapsedMs (captured at ContentProvider.onCreate)

ContentProvider.onCreate
  └─ AnalyticsNativeSdk.onEarlyInit() → reads processStartElapsedMs

Activity.onCreate (first)
  └─ AutoLifecycleCallbacks → AnalyticsNativeSdk.onFirstActivityCreated(timestamp, activityName)
     └─ records firstActivityCreatedElapsedMs + firstActivityName, calls recordAppStartIfReady()

ReactMarker (APP_STARTUP_END / CONTENT_APPEARED)
  └─ AnalyticsNativeSdk.onReactNativeStartupMarker()
     └─ records jsStartupEndElapsedMs, calls recordAppStartIfReady()

recordAppStartIfReady()
  └─ all 3 timestamps present → compute cold/warm + duration → emit MetricSample
```

## Edge Cases
- `/proc/self/stat` unreadable → `processStartElapsedMs` stays 0, no app-start sample emitted
- Activity never created (background service) → no sample emitted
- RN marker never fires → no sample emitted
- Marker fires before activity created → `recordAppStartIfReady()` gates on all 3 timestamps, so it waits
