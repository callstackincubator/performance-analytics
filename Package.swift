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
      path: "packages/react-native-sdk/apple/Sources/CallstackPerformanceAnalytics",
      resources: [.copy("PrivacyInfo.xcprivacy")],
      linkerSettings: [
        .linkedLibrary("z")
      ]
    ),
    .testTarget(
      name: "CallstackPerformanceAnalyticsTests",
      dependencies: ["CallstackPerformanceAnalytics"]
    )
  ]
)
