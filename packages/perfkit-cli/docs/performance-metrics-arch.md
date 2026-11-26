# Performance metrics architecture

How perfkit-cli measures **CPU**, **memory** and **FPS**: what runs, when, which extra calls it makes, the constants involved, and the known limits. `initialDisplay` and `fullDisplay` are still generated (`fakeMetrics` in `packages/perfkit-cli/src/metrics.ts`) and are not covered here.

Code lives in `packages/perfkit-cli/src/core/metrics/`, unless a path says otherwise. The prebuilt helpers live in `packages/perfkit-cli/native/`.

## Overview

```mermaid
flowchart LR
  perf[perf.ts measure loop] --> session[MetricsSession<br/>session.ts]
  session --> reduce[reduce.ts<br/>one value per window]
  session --> acpu[Android CPU/RAM<br/>mobile-dev-cpu over adb]
  session --> icpu[iOS CPU/RAM<br/>debugserver]
  session --> afps[Android FPS<br/>mobile-dev-fps / Perfetto]
  session --> ifps[iOS FPS<br/>mobile-dev-ios-fps / device counter service]
  session --> quiet[Frame-quiet wait<br/>dumpsys gfxinfo, Android]
  reduce --> agg[metrics.ts<br/>p50/p95 + budgets]
  agg --> report[report JSON / HTML]
```

- Collectors start **once per test**, after `app.open()` and the device check. They stream until the test ends.
- Every sample is timestamped on the **host** when it arrives (`performance.now()`), so device and host clocks never need aligning.
- An iteration's metrics are the samples that fall around the host markers `t0` and `t1Metrics`.
- Setting `PERF_COLLECT_ONLY` skips the collectors. With no agent-device session, CPU, memory and FPS are reported as `n/a`.

## The measure loop

```mermaid
sequenceDiagram
  participant L as perf.ts loop
  participant E as e2e runner
  participant S as MetricsSession
  participant A as App
  L->>L: t0 = performance.now()
  L->>E: run (taps and asserts)
  E->>A: accessibility snapshots, every 100 ms while waiting
  L->>L: t1 = performance.now()  (run.ms ends here)
  L->>S: wait 1: settled(t1)
  S->>A: dumpsys gfxinfo every 50 ms until 200 ms quiet (Android)
  S-->>L: t1Metrics = time of the last new frame
  Note over L,A: metrics window is t0 → t1Metrics
  L->>E: reset, then ready (toBeVisible)
  L->>S: window(t0, t1Metrics): started, NOT awaited
  L->>S: wait 2: settled(now) + transition floor since reset
  Note over L,S: next iteration starts; the late FPS bucket arrives meanwhile
  L->>S: after the last iteration: await every pending window
```

| Step | In the metrics window? | Notes |
|---|---|---|
| `run` | Yes | `run.ms` is `t1 − t0`. |
| Wait 1 (`settled(t1)`) | Yes | Android only. On a pushed screen the content is in the tree while it is still sliding in, so the window stays open until frames stop. On iOS it returns `t1` at once. |
| `reset`, `ready` | No | |
| `window()` | No | Started right after `ready` but read only after the last iteration, so the ~2 s FPS lag overlaps wait 2 and the following iterations instead of idling. It resolves once a CPU sample (and FPS bucket on a device) at or after `t1Metrics` has arrived, up to `lateMs` from the call. Sample buffers are never trimmed, so a late read gives the same result. If an iteration fails, windows already resolved are kept and the rest are not awaited. |
| Wait 2 | No | Frames quiet (Android) **and** at least the e2e `transition` budget since `reset` ended (`remainingMs` in `src/core/wait.ts`). Without the floor, the runner's own sleep before the next `run`'s first tap would land inside `run`. |

Warmup iterations are always excluded from the aggregates.

## How each metric is computed

`reduce.ts` turns one window into one value per metric. It applies no outlier handling.

```mermaid
flowchart LR
  lo[last sample ≤ t0] -->|CPU-time delta ÷ device wall-time delta| cpu[cpu %]
  hi[first sample ≥ t1Metrics] --> cpu
  inside[samples inside window] -->|max| mem[memory MB]
  lo -. no sample inside .-> mem
  hi -. no sample inside .-> mem
  buckets[FPS buckets overlapping window] -->|mean of non-null| fps[fps]
```

| Metric | Formula | `null` when |
|---|---|---|
| **cpu** | (cumulative CPU time at `hi` − at `lo`) ÷ (device time at `hi` − at `lo`) × 100. 100 = one full core. The window snaps out to the bracketing samples, and `windowMs`/`sampleCount` record how wide it became. | A bracket is missing, the two samples come from different processes (epoch change), or a counter or clock went backwards |
| **memory** | Peak of the samples inside the window, in MB (1024²). Falls back to the peak of the two bracketing samples when none lands inside. | No samples at all |
| **fps** | Mean of the non-null FPS buckets that overlap the window | Simulator or emulator, or no bucket overlaps |

Aggregation (`src/metrics.ts`): p50/p95 are **nearest-rank** over the valid measured iterations, ignoring nulls, rounded to 1 decimal place. With 5 measured iterations, p95 is the max. A budget on a metric that has no values is `skipped` with a warning, never failed.

### Android CPU and memory: `cpu/android.ts`, the `mobile-dev-cpu` helper

```mermaid
flowchart LR
  host[perfkit-cli] -->|adb push, once per binary hash| bin[/data/local/tmp/mobile-dev-cpu-sha/]
  host -->|adb shell -T helper PID 100| helper[helper on the device]
  helper -->|every 100 ms: /proc/PID/stat, statm, task/*/stat| proc[(kernel /proc)]
  helper -->|one JSON line per sample on stdout| host
```

- The helper (C, adapted from Flashlight's collector) samples every 100 ms. For each sample it reads:
  - `/proc/<pid>/stat` for the process ticks and start time;
  - `/proc/<pid>/statm`;
  - `/proc/<pid>/task/*/stat` for each thread.
- **CPU:** cumulative `utime + stime` ticks converted to µs (`AndroidCpuSampler.cumulativeCpuUs`). The helper's monotonic clock provides the wall time.
- **Memory:** **anonymous RSS** = `statm` resident − shared (heap, native allocations, bitmaps). It leaves out file-backed pages (mapped code, fonts, libraries) that the OS reclaims at will, so it reads lower than the RSS that other tools show.
- The binary is checked against the SHA-256 in `native/android-cpu/release.json` before it is pushed. It is pushed atomically (temp file, `chmod 700`, `mv`), so concurrent runs can share it.
- If the process start time changes (the app restarted), the helper exits. The session then re-resolves the pid and starts a new epoch.

### iOS CPU and memory: `cpu/ios.ts`, debugserver

- **Simulator:** launches Xcode's own `debugserver` (`<xcode-select>/../SharedFrameworks/LLDB.framework/Resources/debugserver`) on a local port.
- **Physical device:** `mobile-dev-ios-fps debugserver <udid>` opens a tunnel to the paired device's debugserver.
- perfkit-cli attaches with `vAttach`, then enables async profiling: `QSetEnableAsyncProfiling;enable:1;interval_usec:1000000;scan_type:0x4e;`.
- debugserver pushes one profile per second:
  - **CPU:** `task_used_usec` (CPU time of exited threads) plus every live thread's CPU time (`processTime` in `cpu/counters.ts`).
  - **Memory:** **`phys_footprint`**, the figure Xcode's memory gauge shows.
- **Hermes SIGPROF workaround:** the profiler stops the app with SIGPROF (27). perfkit-cli forwards it with `vCont;C1b:<thread>;c` to the interrupted thread only, because Hermes waits for its handler and swallowing the signal deadlocks JS.
- On stop, perfkit-cli interrupts the app, disables profiling and detaches (`D`).

### FPS (physical devices only)

| Platform | Source | Bucket | Notes |
|---|---|---|---|
| Android 12+ | `mobile-dev-fps` helper streaming Perfetto `android.surfaceflinger.frametimeline` | 1 s | Counts presented **DisplayFrames** (present types 1–3), not per-layer SurfaceFrames. A bucket is published about 2 s late (the measure loop reads windows after the last iteration, so this costs no test time) so that delayed present fences can still revise it (same key replaces). |
| iPhone | `mobile-dev-ios-fps fps <udid>`: the `CoreAnimationFramesPerSecond` counter from the iPhone's Instruments service (`com.apple.instruments.server.services.graphics.opengl`, over DTX; the Instruments app is not launched) | One per reading | A reading more than 2.5 s after the previous one gives `null` for that gap. Values must be between 0 and 1000. |

FPS is **device-wide**, not per app, and the report says so. On simulators and emulators the FPS collector is never started.

### Frame-quiet detection: `quiet.ts`, Android only

`waitForQuiet` reads `Total frames rendered` from `adb shell dumpsys gfxinfo <appId>`:
- It polls every 50 ms.
- It stops once no new frame has appeared for 200 ms, or after 3 s for looping animations.
- It returns the time of the reading that first saw the final count: never earlier than `after`, and at most one poll later than the real last frame.
- An unreadable counter returns `after`.

## Every non-trivial call perfkit-cli makes

### Once per test (setup and teardown)

| Platform | Call | Purpose |
|---|---|---|
| Android | `adb shell pidof <appId>` (up to 20 tries, 500 ms apart) | Resolve the pid |
| Android | `adb shell getprop ro.product.cpu.abi` | Pick the helper binary |
| Android | `adb push` + `adb shell "chmod 700 … && mv …"` | Deploy `mobile-dev-cpu` (and `mobile-dev-fps` on a device) |
| Android | `adb shell -T 'MOBILE_DEV_TELEMETRY=off exec <helper> <pid> 100'` | Long-lived CPU/RAM stream |
| Android device | `getprop ro.build.version.sdk`, `perfetto --query` | Check Android 12+ and that the FrameTimeline source exists |
| Android device | `adb shell -T <fps helper>` | Long-lived Perfetto stream (a device-wide trace) |
| iOS simulator | `xcrun simctl spawn <id> launchctl list` | Resolve the pid |
| iOS simulator | `xcode-select --print-path`, then launch `debugserver` | CPU/RAM transport |
| iPhone | `xcrun devicectl device info apps` + `… processes` | Resolve the pid |
| iPhone | `mobile-dev-ios-fps debugserver <udid>`, `mobile-dev-ios-fps fps <udid>` | CPU/RAM tunnel and FPS stream |
| iOS | `vAttach` + `QSetEnableAsyncProfiling` | Attach. **This pauses the app briefly**, which warmup absorbs. |
| All | Teardown: `stop\n` to the Android helper, then detach debugserver (interrupt, disable profiling, `D`) | Stop the collectors |

### Continuously, for the whole test

| Platform | Who does the work | Load on the app |
|---|---|---|
| Android | The helper reads `/proc` every 100 ms, including one file per app thread | None in the app process. The helper runs as its own process and uses device CPU outside the app's counters. |
| iOS | debugserver interrupts the app with SIGPROF once per second, and Hermes runs its handler | A small stop/resume per second inside the app |
| Android device | Perfetto FrameTimeline trace | Device-wide tracing in SurfaceFlinger, not in the app |
| iPhone | The iPhone's Instruments counter service (no Instruments app) | Device-side |
| All | Mock interceptor: answers mocked requests from the in-app bundle, in memory | No network or host traffic for a mocked request |

### Inside the metrics window (the observer cost)

| Call | When | Rate | Cost (Android emulator, idle app) |
|---|---|---|---|
| Accessibility tree snapshot (agent-device), for each e2e action and assertion | `run` | Every 100 ms while a wait is pending (`POLL_INTERVAL_MS` in `e2e/dist/internal/time.js`) | ≈1.8 ms of app CPU per snapshot. A typical 230 ms `run` takes 2–3 of them, about 0.5 pp. |
| `adb shell dumpsys gfxinfo <appId>` | Wait 1 (Android) | Every 50 ms, and each read takes about 20–40 ms | ≈0.4 ms of app CPU per read. About 10 reads per window, about 0.4 pp. |

Total: about **1 percentage point** of a ~17% window (≈9 ms of CPU in ≈0.95 s). The cost is roughly fixed, so it weighs more on light screens. It was measured on one emulator with an idle app and is accurate to about ±30%. On Android the accessibility tree is built only when a snapshot asks for it (`accessibility_enabled` stays 0).

**Memory:** with either poller running, peak anonymous RSS is about 2–3 MB above idle (mean about +1 MB). The extra is short-lived garbage on the Java heap, larger for snapshots, and it does not grow from run to run. On the posts spec's ~80 MB that is about 3%. This was measured on an idle app, 2 clean runs per variant; the baseline itself moves by several MB when the OS trims memory.

**iOS (physical iPhone 17 Pro Max, idle app, debugserver over 30 s windows, 2 clean runs per variant):** idle 0.5–0.8% CPU; with the accessibility snapshot loop (`agent-device snapshot -i` about 2.5 per second) **12.8% CPU**, about 48 ms of app CPU per snapshot (the XCUITest runner makes the app build its accessibility tree on request). Memory did not move (`phys_footprint` 54.3 MB in both). A third snapshot run stalled after one poll and was discarded. In the posts run (cpu p50 28%), snapshots can therefore be a large share of the reading: much larger than on Android (about 1.8 ms per snapshot). Not subtracted; whether snapshots delay frames, and so stretch `run`, has not been measured.

### Outside the window

`reset`, `ready` (`toBeVisible`, snapshots every 100 ms), and wait 2 (the same `gfxinfo` polling, then the transition sleep). None of these are in the CPU/RAM numbers.

## Static values and thresholds

| Value | Where | Meaning |
|---|---|---|
| 100 ms | `ANDROID_SAMPLE_INTERVAL_MS`, `cpu/android.ts` | Android CPU/RAM sampling. The helper accepts 10–60000 ms. |
| 1000 ms | `IOS_SAMPLE_INTERVAL_MS`, `cpu/ios.ts` | iOS sampling. It must be whole seconds: debugserver reads the sub-second part as ns (100 ms produced about 5,500 samples/s). |
| `0x4e` | `scan_type`, `cpu/ios.ts` | debugserver profile fields (per-thread times and memory) |
| 200 / 50 / 3000 ms | `quietMs` / `pollMs` / `maxMs`, `quiet.ts` | Frame-quiet: no new frame for this long / poll gap / give-up cap |
| 500 ms | `DEFAULT_TRANSITION_MS`, `src/e2e-config.ts` | Wait 2 floor. It matches e2e's `transition` default, and `mobile({ transition })` in `e2e.config.ts` overrides it. |
| 100 ms | e2e `POLL_INTERVAL_MS` | The e2e runner's snapshot poll while waiting |
| 5000 ms | `lateMs`, `session.ts` | Maximum wait in `window()` for samples after the window |
| 20 × 500 ms | `PID_ATTEMPTS`, `session.ts` | pid lookup at start |
| 3 × 1000 ms | `restart()`, `session.ts` | Collector restart attempts after it stops |
| 10 s | Android CPU watchdog | No sample for this long means the collector is declared dead |
| 6 s / 15 s | `collectorProcess`, `spawn.ts` | FPS stream watchdog / first-sample timeout |
| 10 s / 5 s | iOS `vAttach` / first profile | Attach timeout / time until the first sample |
| 1 s, published ~2 s late | `frame-timeline.ts` | Android FPS bucket and readback delay; hidden by the deferred `window()` read |
| 2.5 s | `fps/ios.ts` | Maximum gap between iPhone FPS readings that still counts |
| SDK ≥ 31 | `fps/android.ts` | Android FPS requires Android 12+ |
| 1 + 5 | `perf.ts` | Default warmup + measured iterations |
| 1024² | `reduce.ts` | Bytes per MB |

There are no outlier thresholds and no trimming.

## Known limitations

- **iOS sampling is coarse.** At 1 s, a window snaps out to the bracketing samples (often about 2 s), which dilutes a short `run`'s CPU. This is a deliberate choice: debugserver works the same on simulators and devices.
- **Memory differs by platform.** Android reports anonymous RSS and iOS reports `phys_footprint`, so the two are not comparable. Budget each platform separately.
- **FPS** is reported on physical devices only, and it is device-wide.
- **Frame-quiet is Android only.** A screen that keeps animating closes the window at the 3 s cap. The returned time can overshoot the real last frame by up to one poll.
- **Observer cost** (above) is included in the numbers: about 1 pp of CPU and 2–3 MB of peak memory on an Android emulator, but about 48 ms of CPU per snapshot on an iPhone (12.8% vs 0.7% idle at 2.5 snapshots/s). The effect on frame timing is not measured.
- **App restart inside a test:** the collector restarts with a new pid and epoch. A window that spans the restart gets CPU `null`, and its memory may come from the old process (not yet handled).
- **Physical devices:** Android (Samsung SM-S908E) and iPhone (17 Pro Max) were each run with real CPU, memory and FPS. The iPhone needs a development-signed (`get-task-allow`) build for debugserver to attach: `perfkit-cli build ios --device <iPhone>` checks the built `.app` and fails with a fix when it is missing. The agent-device UI runner must also be signed with your team (`AGENT_DEVICE_IOS_TEAM_ID`, `AGENT_DEVICE_IOS_BUNDLE_ID`). Absolute numbers are per phone and per device state; compare only the same device.
- **iOS memory grows across iterations on the iPhone** (peak `phys_footprint` about 21 MB in the first warmup window, 60–85 MB later). It looks like real heap growth, so memory budgets on a phone need a baseline from more than a few iterations.
- **FPS on the iPhone is device-wide** (36 p50, 52.7 p95 on the posts screen) and depends on the reading rate of the iPhone's Instruments counter service.
- **`run` timing spread:** on the Android emulator a few iterations take about 25 ms longer (around 250 ms against a ~230 ms p50), and the cause is unexplained.
- **Small samples:** with 5 measured iterations, p95 is the max.
- The helpers are built from mobile-dev's sources. Their embedded Sentry client is always switched off (`MOBILE_DEV_TELEMETRY=off`, and no release/user/session is passed).
