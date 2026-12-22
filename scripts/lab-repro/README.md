# Lab mode reproduction for PR #24

From this branch, boot an iOS simulator and run the following command on macOS with Xcode, Python 3 and Node.js 22 installed.

```sh
python3 scripts/lab-repro/run.py
```

Pass a simulator UDID as the last argument to choose a device. The script copies the Swift package into a temporary directory, runs the existing compile flag test twice with the same DerivedData directory and then runs a separate XCTest against a local HTTP server. The server uses the SDK's public wire format. It listens only on loopback.

## Reading the results

1. **SwiftPM**. The first build should have lab mode off. The second sets `CALLSTACK_REGRESSION_LAB=1`. On Xcode 27.2, the second build can retain the first build's flag. The script prints the assertion failure and continues with an explicit compiler condition for the remaining checks.
2. **CPU**. The host opens three idle windows at a 100 ms sample interval. It uses the shortest round-trip ping in each drain to align the clocks. If `postsBetweenCloseAndFinalSample` is positive, the CPU interval through the first sample at or after the window end includes transport work. Timing varies across runs. `finalIntervalCpuMs` includes all process CPU in that interval.
3. **Event loss**. The fourth window contains a route mark, 1,999 other marks and a 20 ms measure ending at least 150 ms after the route change. Look for `drainConfirmed: true`, `received: 2000` and `routeReceived: false`. Without the route mark, a consumer using the measure's own duration reports 20 ms.

## Inspecting the React Native observer separately

The Swift package test does not run React Native. In a lab-enabled React Native app with a host connected, set a breakpoint on the vector erase in `PerformanceEntriesUseCase::pushBufferedEntryLocked` and a second one in `PerformanceEntriesUseCase::drainEntries`. After SDK initialization, run this snippet on the app's JS runtime.

```js
for (let i = 0; i < 2100; i++) {
  performance.mark('lab.observer')
}
```

Check whether the production observer reaches the erase after filling 2,048 entries while the production drain stays idle. This checks which path runs. Use a separate measurement to quantify any CPU cost.
