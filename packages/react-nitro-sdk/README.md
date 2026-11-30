# Callstack Performance Analytics for React Nitro

Add `@callstack/performance-analytics-react-nitro` as a direct app dependency.
From this monorepo, use `workspace:*`. React Nitro CLI and renderer
`0.0.1-alpha.17` resolve and register the Swift and Kotlin implementations
when you run `react-nitro prepare` and rebuild your app.

```ts
import { PerformanceAnalytics } from '@callstack/performance-analytics-react-nitro';

PerformanceAnalytics.init({
  host: 'https://perf.example.com',
  apiKey: 'ps_your_project_ingest_key',
});

PerformanceAnalytics.flushNow();
```

Call `init` before mounting your root to include startup in the recording.
The default sampling interval is 10 seconds. Use `sampleIntervalMs`,
`enableBackgroundSampling` (default false), `autoInjectFCP` (default true)
and `enableTouchTracking` (default true) to configure native collection.
`flushNow` persists current samples and requests upload of completed sessions.

## iOS

The module links the native SDK through Swift Package Manager. Import
`CallstackPerformanceAnalytics` in your app delegate. In
`application(_:didFinishLaunchingWithOptions:)`, register background uploads
and subscribe to lifecycle events before the first activation.

```swift
CallstackPerformanceAnalytics.preRegisterBackgroundTaskIfNeeded()
CallstackPerformanceAnalytics.shared.startAutomaticLifecycleTracking()
```

In Info.plist, add
`com.margeloanalyticssdk.upload` to `BGTaskSchedulerPermittedIdentifiers`
and `fetch` to `UIBackgroundModes`.

## Android

Add the SDK's GitHub Packages Maven repository to the app's dependency
repositories. The adapter brings in `com.callstack:performance-analytics-android:0.2.0`
and its C++ dependency. The SDK's manifest provider installs process lifecycle
tracking. See the [Gradle setup](https://github.com/callstackincubator/performance-analytics#android-with-gradle).

The adapter targets native SDK version `0.2.0`. To build this draft before
that tag is published, add a local package override named `performance-analytics`
pointing to this checkout in the example's Xcode workspace.

## Thread benchmarks on Android and iOS

Construct a window on the Hermes thread immediately before the work. End it
on the same thread and pass the returned object to your CI harness.

```ts
import { ThreadBenchmark } from '@callstack/performance-analytics-react-nitro';

const window = new ThreadBenchmark('read-items');
try {
  readItems();
} finally {
  const result = window.end();
  reportToCI(result);
}
```

The constructor and `end()` are synchronous. A window spanning an `await`
also counts other work that runs on that thread before it resumes. JavaScript
represents counts and nanoseconds exactly up to `Number.MAX_SAFE_INTEGER`.
On iOS, the window returns both clocks and the thread ID with
`countersAvailable: false`. The example’s **Run thread benchmark** action
displays the result on either platform.

[Measurement fields and platform support](../../README.md#thread-benchmarks) ·
[Runnable Release harness](../../apps/example-react-nitro/benchmarks/README.md)
