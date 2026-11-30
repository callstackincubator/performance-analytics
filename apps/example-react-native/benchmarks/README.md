# React Native thread benchmark

The benchmark entry runs a checksum on the Hermes JS thread and displays the
JSON result as accessible text. It works before analytics setup. Android
reports PMU counts when the device permits them. iOS reports elapsed time,
thread CPU time, the Darwin TID and `countersAvailable: false`.

From the example's Android directory, build the benchmark entry into a Release
APK with `ENTRY_FILE=benchmarks/index.js ./gradlew :app:assembleRelease`.
For iOS, run `yarn example ios:setup` from the repository root, then build the
example Xcode project in Release with the `ENTRY_FILE=benchmarks/index.js`
build setting. Launch the resulting app to read the recorded window.

For an iOS XCTest performance test running work directly on the test thread,
`XCTCPUMetric(limitingToCurrentThread: true)` records CPU time, cycles and retired
instructions in the test result bundle on supported hardware. A block that
dispatches work to Hermes measures the dispatching thread. The example above
opens its window inside Hermes to measure the JavaScript thread itself.
[Apple's XCTCPUMetric](https://developer.apple.com/documentation/xctest/xctcpumetric)

The package test `ThreadBenchmarkPerformanceTests/testSHA256OnCallingThread`
measures SHA-256 over 8 MiB in XCTest. To collect its available metrics in CI,
run from the repository root with a test device selected:

```sh
xcodebuild -scheme CallstackPerformanceAnalytics -configuration Release \
  -destination "id=$DEVICE_UDID" -resultBundlePath Benchmark.xcresult \
  -only-testing:CallstackPerformanceAnalyticsTests/ThreadBenchmarkPerformanceTests test
xcrun xcresulttool get test-results metrics --path Benchmark.xcresult
```

Inspect the returned metric identifiers before comparing runs. The iOS 27.0
simulator used for this PR returned only the monotonic clock metric.
