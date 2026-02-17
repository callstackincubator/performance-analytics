// swift-tools-version:5.9
import PackageDescription

let package = Package(
  name: "MargeloAnalyticsNative",
  platforms: [
    .iOS(.v13)
  ],
  products: [
    .library(
      name: "MargeloAnalyticsNative",
      targets: ["MargeloAnalyticsNative"]
    )
  ],
  targets: [
    .target(
      name: "MargeloAnalyticsNative",
      path: "packages/ios-native-sdk/Sources/MargeloAnalyticsNative",
      linkerSettings: [
        .linkedLibrary("z")
      ]
    )
  ]
)
