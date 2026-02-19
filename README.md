# margelo-analytics-sdk

Performance analytics SDK suite for React Native, native Android, and native iOS apps.

## Monorepo Layout

- `packages/react-native-sdk`: React Native adapter package (`margelo-analytics-sdk`)
- `packages/android-native-sdk`: Native Android SDK sources (Maven artifact: `com.margelo.analytics:analytics-sdk-android`)
- `packages/ios-native-sdk`: Native iOS SDK sources (CocoaPod/SPM product: `MargeloAnalyticsNative`, podspec at `packages/ios-native-sdk/MargeloAnalyticsNative.podspec`)
- `packages/core-cpp`: Shared C++ components (Android Prefab provider: `com.margelo.analytics:analytics-sdk-core-cpp`)
- `apps/example-react-native`: Example React Native app

## React Native Usage

```ts
import { PerformanceAnalytics } from 'margelo-analytics-sdk';

PerformanceAnalytics.init({
  apiToken: 'your-api-token',
  sampleIntervalMs: 10_000,
  enableBackgroundSampling: false,
});

PerformanceAnalytics.flushNow();
const files = await PerformanceAnalytics.readStoredPayloadFilesForDebug();
```

After `PerformanceAnalytics.init(...)`, the React Native SDK also records these
performance measures automatically:

- `margelo.app.foreground`
- `margelo.app.background`
- `margelo.keyboard.show`
- `margelo.keyboard.hide`

## Native APIs (v1)

Android (`MargeloAnalyticsNative`) and iOS (`MargeloAnalyticsNative`) support:

- `setup(...)`
- `flushNow()`
- `readStoredPayloadFilesForDebug()` (debug helper: returns `current` and `pending` JSON files)
- `mark(...)`
- `measure(...)`
- `recordEntry(...)`

Upload request bodies are sent as gzip-compressed JSON (`Content-Encoding: gzip`).

## Development

```sh
yarn
yarn example start
yarn example android
yarn example ios
```

## License

MIT
