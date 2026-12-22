# Callstack PerformanceAnalytics for Nitro UI

Add `@callstack/nitro-performance-analytics` as a direct app dependency.
From this monorepo, use `workspace:*`. Nitro UI CLI and renderer
`0.3.0` resolve and register the Swift and Kotlin implementations
when you run `nitro-ui prepare` and rebuild your app.

```ts
import { PerformanceAnalytics } from '@callstack/nitro-performance-analytics';

PerformanceAnalytics.init({
  host: 'https://perf.example.com',
  apiKey: 'your_project_id',
});

PerformanceAnalytics.flushNow();
```

Call `init` only when collection is allowed. To include startup in the recording,
initialize before mounting your root. Persist opt-out in the app and call
`PerformanceAnalytics.withdrawConsent()` to stop sampling and clear unsent data.
Resume with `init` only after a new opt-in.
The default sampling interval is 10 seconds. Use `sampleIntervalMs`,
`enableBackgroundSampling` (default false), `autoInjectFCP` (default true)
and `enableTouchTracking` (default false) to configure native collection.
The SDK queues new samples for upload every 60 seconds and on backgrounding.
Call `flushNow()` to queue them immediately. The server must support
[incremental uploads](../../README.md#incremental-uploads).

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

Include `mavenCentral()` in the app's Gradle dependency repositories.
The adapter brings in `com.callstack:performance-analytics-android:0.4.0`
and its C++ dependency. The SDK's manifest provider installs process lifecycle
tracking. See the [Gradle setup](https://github.com/callstackincubator/performance-analytics#android-with-gradle).

## Thread benchmarks on Android and iOS

Construct a window on the Hermes thread immediately before the work. End it
on the same thread and pass the returned object to your CI harness.

```ts
import { ThreadBenchmark } from '@callstack/nitro-performance-analytics';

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
[Runnable Release harness](../../apps/example-nitro-ui/benchmarks/README.md)
