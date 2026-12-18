// swift-tools-version:5.9
import Foundation
import PackageDescription

// `CALLSTACK_REGRESSION_LAB=1` compiles in the local-only lab mode (see LabMode.swift); off by default.
let labSettings: [SwiftSetting] = ProcessInfo.processInfo.environment["CALLSTACK_REGRESSION_LAB"] == "1"
  ? [.define("CALLSTACK_REGRESSION_LAB")] : []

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
      swiftSettings: labSettings,
      linkerSettings: [
        .linkedLibrary("z")
      ]
    ),
    .testTarget(
      name: "CallstackPerformanceAnalyticsTests",
      dependencies: ["CallstackPerformanceAnalytics"],
      swiftSettings: labSettings
    )
  ]
)
