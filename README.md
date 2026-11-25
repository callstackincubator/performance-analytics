# PerfKit SDK

Performance analytics SDK suite for React Native, native Android, and native iOS apps.

## Monorepo Layout

- `packages/react-native-sdk`: React Native adapter package (`margelo-analytics-sdk`)
- `packages/android-native-sdk`: Native Android SDK sources (Maven artifact: `com.margelo.analytics:analytics-sdk-android`)
- `packages/ios-native-sdk`: Native iOS SDK sources (CocoaPod/SPM product: `MargeloAnalyticsNative`, podspec at `packages/ios-native-sdk/MargeloAnalyticsNative.podspec`)
- `packages/core-cpp`: Shared C++ components (Android Prefab provider: `com.margelo.analytics:analytics-sdk-core-cpp`)
- `apps/example-react-native`: Example React Native app
- `apps/example-expo`: Example Expo development app

## React Native Usage

```ts
import { PerformanceAnalytics } from 'margelo-analytics-sdk';

PerformanceAnalytics.init({
  host: 'https://perf.example.com',
  apiKey: 'ps_your_project_ingest_key',
  sampleIntervalMs: 10_000,
  enableBackgroundSampling: false,
});

PerformanceAnalytics.flushNow();
const files = await PerformanceAnalytics.readStoredPayloadFilesForDebug();
```

Create a project and an API key in your PerfKit instance's **Settings** screen.
`host` is the instance's base URL, including any deployment path. It is required
for both hosted and self-hosted installations; there is no implicit destination.
The key determines the project that owns the uploaded data. Use a different key
for each app, and revoke a key in the instance to stop accepting its uploads.

The `apiToken` configuration field has been replaced by `apiKey`. Both native
SDKs also require the instance host. Invalid host URLs and empty keys throw
during React Native configuration.

After `PerformanceAnalytics.init(...)`, the React Native SDK also records these
performance measures automatically:

- `margelo.app.foreground`
- `margelo.app.background`
- `margelo.keyboard.show`
- `margelo.keyboard.hide`

### First contentful paint and custom draw markers

By default, PerfKit records `margelo.fcp` once per app process. Call
`PerformanceAnalytics.init` before mounting your React root so the SDK can
observe its first content. The duration runs from app start to the native draw
pass following React Native's first root child. Set `autoInjectFCP: false`
to disable this automatic measure.

Mount a `MeasurementView` alongside the content you want to time. Its
`onFirstDrawnFinished` callback fires once per mount, after the native draw
pass, with a Unix timestamp in milliseconds. Each marker works independently,
including when automatic FCP is disabled.

```tsx
import { MeasurementView } from 'margelo-analytics-sdk';

<MeasurementView
  onFirstDrawnFinished={({ timestampMs }) => {
    reportHeroDraw(timestampMs);
  }}
/>
```

This replaces `autoInjectTTI`, `TTIMeasurementView`, and the automatic
`margelo.tti` entry. Apps can define their own interactive or content-ready
milestones using the callback.

## Native APIs (v1)

Android (`MargeloAnalyticsNative`) and iOS (`MargeloAnalyticsNative`) support:

- `setup(...)`
- `flushNow()`
- `readStoredPayloadFilesForDebug()` (debug helper: returns `current` and `pending` JSON files)
- `mark(...)`
- `measure(...)`
- `recordEntry(...)`

Upload request bodies are sent to `POST <host>/api/v1/sessions` as gzip-compressed
JSON (`Content-Encoding: gzip`), authenticated with `x-api-key`. Device details,
session metadata, and samples retain their native schema and units.

A session lasts for one app process. `flushNow()` persists the active session,
but uploads only completed sessions from previous app processes. Restart the
app and flush to send a completed session. The server commits sessions before
acknowledging them and deduplicates retries by project and session ID.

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

The examples use React Native 0.88.1 and React 19.3.0. The Expo example uses SDK 58.
The React Native adapter requires React Native 0.87 or newer.
Node 22.13 or newer, Xcode with an installed iOS simulator, and the Android SDK
are required for the respective platforms. The SDK and Expo example use React
Native's Strict TypeScript API.

For the Expo example:

```sh
yarn workspace margelo-analytics-sdk-example-expo start --port 8082
yarn workspace margelo-analytics-sdk-example-expo ios
yarn workspace margelo-analytics-sdk-example-expo android
```

Its config plugin links the monorepo's native packages during `expo prebuild`.
Use a development build; Expo Go does not include this SDK's native code.

The SaaS runs directly with Bun in the adjacent `performance-saas` checkout:

```sh
cd ../performance-saas
bun install
bun dev
```

For a local instance, use `http://localhost:3000` as the host. On Android, forward
the device's port to the computer with `adb -s <serial> reverse tcp:3000 tcp:3000`.
For a physical iPhone, use a host reachable from the device.

Validation:

```sh
yarn typecheck
yarn lint
yarn workspace margelo-analytics-sdk-example-expo exec tsc --noEmit
yarn build:ios-native:spm
```

## License

MIT
