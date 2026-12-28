# Callstack PerformanceAnalytics SDK

Performance analytics SDK suite for React Native, Nitro UI, native Android, and native iOS apps.

See the [privacy and store disclosure guide](PRIVACY.md) before integrating the SDK.

## Monorepo Layout

- `packages/react-native-sdk`: React Native adapter package (`@callstack/react-native-performance-analytics`)
- `packages/android-native-sdk`: Native Android SDK sources (Maven artifact: `com.callstack:performance-analytics-android`)
- `packages/react-native-sdk/apple`: Native iOS SDK sources (CocoaPod/SPM product: `CallstackPerformanceAnalytics`, podspec at `packages/react-native-sdk/apple/CallstackPerformanceAnalytics.podspec`)
- `packages/core-cpp`: Shared C++ components (Android Prefab provider: `com.callstack:performance-analytics-core-cpp`)
- `apps/example-react-native`: Example React Native app
- `apps/example-expo`: Example Expo development app
- `packages/nitro-sdk`: Nitro UI adapter (`@callstack/nitro-performance-analytics`)
- `apps/example-nitro-ui`: Nitro UI example for iOS and Android
- `actions/regression-tests`: [GitHub Action](actions/regression-tests/README.md) that compares a pull request's app with its base on a real phone, Android or iPhone

## Nitro UI example

For iOS, name the checkout directory `performance-analytics` so Xcode matches the local SDK to its Swift package dependency.

With Bun and the iOS or Android toolchain installed, run the following from the repository root.

```sh
corepack yarn install
cd apps/example-nitro-ui
bun run prepare:nitro
bun run start
```

Press `i` or `a` in the dev server to open the example on iOS or Android.
Enter an instance URL and public project ID, then tap **Start recording**.
**Flush samples** queues the samples recorded so far for upload.
See the [Nitro UI package guide](packages/nitro-sdk/README.md) to integrate another app.

## React Native Usage

```sh
npm install @callstack/react-native-performance-analytics
```

```ts
import { PerformanceAnalytics } from '@callstack/react-native-performance-analytics';

PerformanceAnalytics.init({
  host: 'https://perf.example.com',
  apiKey: 'your_project_id',
  sampleIntervalMs: 10_000,
  enableBackgroundSampling: false,
});

PerformanceAnalytics.flushNow();
const files = await PerformanceAnalytics.readStoredPayloadFilesForDebug();
```

Copy the public project ID from **Settings → General** into `apiKey`.
Keep CLI keys out of the app. Set `host` to the base URL of your hosted or
self-hosted instance, including any deployment path.

The `apiToken` configuration field has been replaced by `apiKey`. Both native
SDKs also require the instance host. Invalid host URLs and empty keys throw
during React Native configuration.

After `PerformanceAnalytics.init(...)`, the React Native SDK also records these
performance measures automatically:

- `app.foreground`
- `app.background`
- `app.keyboard.show`
- `app.keyboard.hide`

Tap and scroll collection is off by default on all platforms. To opt in,
set `enableTouchTracking: true` at initialization. This records the gesture,
view class and identifier, and scroll direction where applicable.

### Withdrawing consent

Persist the user's decision in the app. Where consent is required, call
`init` only after opt-in. Call `PerformanceAnalytics.withdrawConsent()` when
the user opts out, including at startup if a previous run left queued data.
This stops production sampling and retries, requests cancellation of uploads
and clears unsent data. An upload already received by the server requires
separate server-side deletion. Call `init` again only after renewed consent.

Native callers use `CallstackPerformanceAnalytics.shared.withdrawConsent()`
on iOS and `CallstackPerformanceAnalytics.withdrawConsent(context)` on Android.
This API applies to the production SDK. Keep the separately compiled local
regression lab out of distributed builds.

### First contentful paint and custom draw markers

By default, the SDK records `app.fcp` once per app process. Call
`PerformanceAnalytics.init` before mounting your React root so the SDK can
observe its first content. The duration runs from `app.launchStart` to the
native draw pass following React Native's first root child. Set `autoInjectFCP: false`
to disable this automatic measure.

The SDK registers two React Native performance marks for the first visible app
open in a process. Both are available with automatic FCP disabled.

| Mark | Cold start | Warm start |
| --- | --- | --- |
| `app.processStart` | Creation of the app process | Same timestamp, including time spent in the background |
| `app.launchStart` | Same as `app.processStart` | First activity creation on Android or first activation on prewarmed iOS |

Android classifies a first activity created within three seconds of the SDK's
early initialization as cold. iOS recognizes prewarm through `ActivePrewarm`. An
iOS background launch without that flag is classified as cold.
`PerformanceAnalytics.getAppStartType()` returns `'cold'` or `'warm'` once
the launch anchor is available. Subsequent foregrounds keep the original marks.

For example, suppose Home is the initial route and its populated feed is the
largest content you want to measure. Initialize the SDK before registering
the React root, then mount the marker when the feed replaces the skeleton
on the visible Home screen.

```tsx
import {
  MeasurementView,
  PerformanceAnalytics,
  type FirstDrawnFinishedEvent,
} from '@callstack/react-native-performance-analytics';

PerformanceAnalytics.init({ host, apiKey, autoInjectFCP: true });

let recordedHomeLCP = false;

function recordHomeLCP({ uptimeMs }: FirstDrawnFinishedEvent) {
  if (recordedHomeLCP) return;
  const appStartType = PerformanceAnalytics.getAppStartType();
  if (appStartType === undefined) return;

  performance.measure('home.lcp', {
    start: 'app.launchStart',
    end: uptimeMs,
  });
  recordedHomeLCP = true;
}

function HomeScreen() {
  const feed = useHomeFeed();
  if (feed === undefined) return <HomeSkeleton />;

  return (
    <>
      <HomeFeed items={feed} />
      <MeasurementView onFirstDrawnFinished={recordHomeLCP} />
    </>
  );
}
```

The callback fires once per mount. `uptimeMs` uses the same clock as
`performance.now()`. `timestampMs` gives the same draw in Unix milliseconds.
The guard counts Home once if navigation remounts it.
The SDK includes the measure in the uploaded session. Group FCP and custom
Home LCP measures by `sessionMetadata.appStartType` (`cold` or `warm`).
Automatic FCP also carries `dimensions.appStartType`. The startup sample
records `appStartTimeType` (1 cold, 2 warm).

On Android, compare starts within the same app version and start type using
two optional fields in `sessionMetadata`. Every chunk carries the same values.

- `artCompilationMode` describes the base APK loaded by this process on
  Android 14 and later. The SDK maps [ART's optimization flags](https://developer.android.com/reference/dalvik/system/DexFile.OptimizationInfo)
  to `unverified` (no optimization flags set), `verify` (verified only),
  `speed-profile` (profile-guided compilation) or `speed` (full compilation).
  A queued profile only affects the mode once ART compiles it and the app
  loads the result. These flags don't distinguish baseline, cloud and
  on-device profiles. Treat a missing mode as unknown.
- `appInstallAgeHours` counts whole hours from first installation to session
  start. Zero means less than an hour. Updating the app preserves its install
  age. Missing or future install times leave this field absent.

SDK-owned performance entry names now use the `app.*` prefix. Update saved
queries for FCP, app state, keyboard, navigation, and touch entries. Previously
uploaded sessions retain their original names.

This replaces `autoInjectTTI`, `TTIMeasurementView`, and the automatic
`margelo.tti` entry. Apps can define their own interactive or content-ready
milestones using the callback.

### Choosing measurement labels

The SDK observes React Native performance marks and measures, including those
created by other libraries. It sends their names and timings and omits the
`detail` object. Use static names such as `checkout.submit` and keep account
IDs, URLs, tokens and message text out of names, screen labels and view IDs.
Android touch events never use accessibility descriptions as identifiers.

Use `PerformanceAnalytics.record` for intentional custom measurements.
The SDK sends the dimensions you provide. Select safe values such as
`{ source: 'push' }` in your app before calling it.

### Frames and screen navigation

After setup, the SDK collects foreground frame timing even when the app has no screen markers.
To split each screen's frames into **entering** and **steady**, register the root React Navigation
container on readiness and attach the same integration's listeners to each participating navigator.
The Expo Router example uses the same integration for its root stack and nested tabs.

```tsx
const navigation = reactNavigationIntegration();
const ref = createNavigationContainerRef();

<NavigationContainer ref={ref} onReady={() => navigation.registerNavigationContainer(ref)}>
  <Stack.Navigator screenListeners={navigation.screenListeners}>
    {/* screens */}
  </Stack.Navigator>
</NavigationContainer>
```

For a custom navigator, call the public markers from its transition callbacks. Use stable screen
names such as `ProductDetails` across visits. Keep the handle for the individual transition.

```ts
import { screenNavigation } from '@callstack/react-native-performance-analytics';

screenNavigation.screen('Feed'); // Feed is visible and settled.
const opening = screenNavigation.beginTransition('Feed', 'ProductDetails');
// In the animation completion callback:
opening.settle();
// A cancelled gesture calls opening.cancel() instead.
```

A frame during an observed transition belongs to the destination and carries its source and
transition ID. A cancelled gesture restores the source. A superseding transition interrupts the
previous handle. A route change without an observed animation boundary has an unknown phase.
React Navigation markers take effect when JavaScript delivers the callbacks. A busy JS thread
can shift these boundaries relative to the native animation. Frame durations are measured natively.

| Measurement | Availability | Meaning |
| --- | --- | --- |
| Android late frames | Android 7+ | Hardware-rendered activity window frames. Android 12+ compares total duration to the OS frame deadline. Older versions use the display refresh budget. First draws are excluded. Dropped callback reports are recorded separately. |
| iOS late frames and estimated hitch time | iOS 18+ | Passive UIKit updates in foreground window scenes. Counts app commits past their deadline and estimates missed presentation time from refresh cadence. GPU and compositor delays can differ from this estimate. |
| Apple MetricKit hitch ratios | iOS 14+ | OS-reported scroll hitch ratio for the payload period. With the iOS 26+ SDK and runtime, animation hitch ratio is also recorded. Apple supplies the units and reporting period. |

The Performance page computes aggregate and per-screen late-frame rates from summed frame counts.
Unknown-phase and unattributed frames contribute to totals. iOS hitch time is additive across scopes.
MetricKit ratios appear in their own dated reports. Google Play Android vitals and MetricKit each
apply their own reporting and aggregation rules.

### iOS dependency managers

The npm package includes its Swift sources and a React Native SwiftPM manifest.
In a SwiftPM app, run React Native’s SwiftPM setup after installing the SDK.
The app’s codegen package supplies the matching native module and Fabric headers.
In a CocoaPods app, add the bundled native pod inside your app target before running
`pod install` (the path below assumes a Podfile under `ios/`):

```ruby
pod 'CallstackPerformanceAnalytics', :path => '../node_modules/@callstack/react-native-performance-analytics/apple'
```

## Native SDK installation

### iOS with Swift Package Manager

In Xcode, add `https://github.com/callstackincubator/performance-analytics.git` as a
package dependency, select version `0.3.0`, and link the `CallstackPerformanceAnalytics`
product to the app target. Xcode and CI need read access to the private repository.

`callstack regression` measures a build with the SDK's local-only lab mode compiled in. Make one by
giving `packages/react-native-sdk/apple/RegressionLab.xcconfig` to the build. It works in a build
folder that made a normal build before, and the next build without it is a normal one again:

```sh
XCODE_XCCONFIG_FILE=/path/to/RegressionLab.xcconfig xcodebuild -scheme YourApp build
```

In a React Native app, `callstack regression build ios` does this for you.

### Android with Gradle

Native Android, React Native, and Nitro UI apps resolve the SDK from Maven Central.
Include `mavenCentral()` in your app's dependency repositories in `settings.gradle.kts`.

```kotlin
dependencyResolutionManagement {
  repositories {
    google()
    mavenCentral()
  }
}
```

In a native Android app, add the dependency below. The React adapters declare
it for you. Gradle also resolves the SDK's C++ dependency.

```kotlin
dependencies {
  implementation("com.callstack:performance-analytics-android:0.3.0")
}
```

## Native APIs (v1)

The Android and iOS SDKs expose `CallstackPerformanceAnalytics` with these methods:

- `setup(...)`
- `flushNow()`
- `readStoredPayloadFilesForDebug()` (debug helper: returns `current` and `pending` JSON files)
- `mark(...)`
- `measure(...)`
- `record(...)`
- `recordEntry(...)`

### Incremental uploads

One process creates one session. The SDK checkpoints samples locally, then seals
a chunk every 60 seconds while sampling, when the app enters the background,
and on `flushNow()`. The next chunk contains only new samples. Background execution
and network availability determine when the server receives each upload.
`flushNow()` requests delivery and returns without waiting for the network.

Upgrade your server before updating the SDK. It must handle
`POST <host>/api/v1/sessions/chunks` with gzip-compressed JSON and the
`x-api-key` header. Each chunk carries the same `sessionId`, its own `chunkId`,
device information, session metadata and samples. The server deduplicates
retries by project, session and chunk. It echoes the `chunkId` once the upload
has been committed or queued for hosted import.
The SDK keeps each sealed file until it receives that acknowledgment.
On the next launch, it also sends the last checkpoint from an interrupted
session. Completed files saved by earlier SDKs use `POST <host>/api/v1/sessions`.

## Custom measurements

Use `record` once per event to keep related measurements together. For example,
when a chat sync ends, record its ready time and the number of events fetched.

```ts
import { PerformanceAnalytics } from '@callstack/react-native-performance-analytics';

PerformanceAnalytics.record('chat.sync', {
  metrics: {
    readyMs: { value: 420, unit: 'ms' },
    fetchedCount: { value: 120, unit: 'count' },
  },
  dimensions: { source: 'push' },
  outcome: 'success',
});
```

```swift
import CallstackPerformanceAnalytics

let ready = MetricValue(420, unit: "ms")
let fetched = MetricValue(120, unit: "count")
let metrics = ["readyMs": ready, "fetchedCount": fetched]
CallstackPerformanceAnalytics.shared.record(
  "chat.sync", metrics: metrics, dimensions: ["source": "push"], outcome: .success
)
```

```kotlin
import com.callstack.performanceanalytics.CallstackPerformanceAnalytics
import com.callstack.performanceanalytics.MetricOutcome
import com.callstack.performanceanalytics.MetricValue

val ready = MetricValue(420.0, "ms")
val fetched = MetricValue(120.0, "count")
val metrics = mapOf("readyMs" to ready, "fetchedCount" to fetched)
val dimensions = mapOf("source" to "push")
CallstackPerformanceAnalytics.record("chat.sync", metrics, dimensions, MetricOutcome.SUCCESS)
```

Use stable names, include the unit in each field name, and choose dimensions
with a small set of possible values. Avoid user identifiers and personal data.
Dimensions and outcome (`success` or `failure`) are optional. Supply the outcome
on both successful and failed attempts to measure failure rates.
In Platform, open **Performance → Custom measurements** and select
`chat.sync / readyMs (ms)`. Group by `source` to compare sync triggers.

`record` returns `true` when queued. It returns `false` and skips the whole event
for an empty metric set, non-finite value, blank name or unit, or reserved key.
The SDK reserves `performanceStartTimeMs` and `performanceDurationMs` in metrics,
and `entryName`, `entryType`, `outcome` and the `unit.` prefix in dimensions.

### React render profiling

Wrap the subtree you want to measure in `RenderProfiler` and use the same
component ID across visits.

```tsx
import { RenderProfiler } from '@callstack/react-native-performance-analytics';

function ChatScreen() {
  return (
    <RenderProfiler id="Chat">
      <ChatMessages />
    </RenderProfiler>
  );
}
```

Each committed render records a `react.render` event with `component` and
`phase` dimensions. `actualDurationMs` measures React's render work for that
commit. `baseDurationMs` estimates the cost of rendering the whole subtree
without memoization. These timings exclude native drawing. React enables
profiler callbacks in development and in profiling-enabled production builds.
Standard release builds omit the callbacks.

## Thread benchmarks

React Native and Nitro UI export `ThreadBenchmark` on Android and iOS.
Import it from the adapter your app uses. Swift apps can construct
`try ThreadBenchmark(name:)` from `CallstackPerformanceAnalytics`. Kotlin apps
use `com.callstack.performanceanalytics.ThreadBenchmark` on any app thread.
Each instance starts a named window and returns its result once, on the thread
that created it. Opening a window opts into the hardware counters. The API
can run independently of analytics setup, sampling and upload.

```kotlin
val window = ThreadBenchmark("decode")
try {
  decode()
} finally {
  val result = window.end()
  reportToCI(result)
}
```

| Field | Meaning |
| --- | --- |
| `name`, `threadId` | Window name and OS thread ID of the caller. |
| `elapsedMs` | Monotonic wall time including waits within this window. |
| `threadCpuMs` | CPU time consumed by this thread, from `CLOCK_THREAD_CPUTIME_ID`. The telemetry field `cpuTotalTimeMs` covers the whole process. |
| `instructions`, `cycles` | Raw retired instructions and CPU cycles for user-space execution on this thread. Both events share one Linux perf group. |
| `countersAvailable` | True when the group supplied counts with positive running time. |
| `timeEnabledNs`, `timeRunningNs` | Android kernel-reported enabled and scheduled time. Equal positive values mean full coverage. A smaller running time means partial coverage. Counts are unscaled. |
| `counterErrno` | Platform error number when the counters are unavailable. The clocks remain available. |

Unavailable hardware values are nullable on Android and optional in JavaScript.
A group scheduled for zero time reports its coverage and omits both counts.
Each participating thread needs its own window. Use a separate monotonic timer
from dispatch to completion for the duration of a multi-thread action.
On iOS, both adapters return the Darwin thread ID and the two clocks.
`countersAvailable` is false and `counterErrno` is `ENOTSUP`. The in-app
result omits instructions, cycles and counter coverage. XCTest can separately
collect CPU metrics for a performance-test block on its calling thread.
[Apple’s XCTCPUMetric](https://developer.apple.com/documentation/xctest/xctcpumetric)

[React Native Release example](apps/example-react-native/benchmarks) ·
[Android instrumentation and CI invocation](apps/example-nitro-ui/benchmarks/README.md)

## Development

```sh
corepack yarn install
cp apps/example-react-native/.env.example apps/example-react-native/.env
cp apps/example-expo/.env.example apps/example-expo/.env
# Set each example's host and project key in its .env file.
yarn example start
yarn example android
yarn example ios
```

The bare example uses React Native 0.89.0-rc.3 with Swift Package Manager on iOS.
The Expo SDK 58 example uses React Native 0.88.1 and CocoaPods. Both use React 19.3.0.
The React Native adapter requires React Native 0.87 or newer.
Node 22.13 or newer, Xcode with an installed iOS simulator, and the Android SDK
are required for the respective platforms. The SDK and Expo example use React
Native's Strict TypeScript API.

The bare example reads `PERFORMANCE_ANALYTICS_HOST` and `PERFORMANCE_ANALYTICS_API_KEY` from its `.env` file
when Metro builds the JavaScript bundle. To open the iOS example in Xcode,
run `yarn example ios:setup` after installing dependencies and open the
`MargeloAnalyticsSdkExample.xcodeproj`. Setup resolves the native packages and runs React Native codegen.

For the Expo example:

```sh
yarn workspace @callstack/performance-analytics-example-expo start --port 8082
yarn workspace @callstack/performance-analytics-example-expo ios
yarn workspace @callstack/performance-analytics-example-expo android
```

Its config plugin links the monorepo's native packages during `expo prebuild`.
Use a development build; Expo Go does not include this SDK's native code.

The SaaS runs directly with Bun in the adjacent `performance-saas` checkout:

```sh
cd ../performance-saas
bun install
bun dev
```

Production uploads require HTTPS. Configure the final instance URL directly
because the SDK does not follow redirects. Debug builds can use HTTP for local
development if the app's network security settings allow it.

For a local instance, use `http://localhost:3000` as the host. On Android, forward
the device's port to the computer with `adb -s <serial> reverse tcp:3000 tcp:3000`.
For a physical iPhone, use a host reachable from the device.

Validation:

```sh
yarn typecheck
yarn lint
yarn workspace @callstack/performance-analytics-example-expo exec tsc --noEmit
yarn build:ios-native:spm
cd apps/example-react-native/android
./gradlew :performance-analytics-android:testDebugUnitTest -PmargeloAnalyticsSdkEnableLogging=false
```

## License

MIT
