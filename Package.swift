// swift-tools-version:5.9
import PackageDescription

let package = Package(
  name: "CallstackPerformanceAnalytics",
  platforms: [
    .iOS(.v13)
  ],
  products: [
    .library(
      name: "CallstackPerformanceAnalytics",
      targets: ["CallstackPerformanceAnalytics"]
    )
  ],
  targets: [
    .target(
      name: "CallstackPerformanceAnalytics",
      path: "packages/ios-native-sdk/Sources/CallstackPerformanceAnalytics",
      linkerSettings: [
        .linkedLibrary("z")
      ]
    )
  ]
)
