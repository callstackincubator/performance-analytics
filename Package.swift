// swift-tools-version:5.9
import Foundation
import PackageDescription

// `PERFKIT_LAB=1` compiles in the local-only lab mode (see LabMode.swift); off by default.
let labSettings: [SwiftSetting] = ProcessInfo.processInfo.environment["PERFKIT_LAB"] == "1"
  ? [.define("PERFKIT_LAB")] : []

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
      swiftSettings: labSettings,
      linkerSettings: [
        .linkedLibrary("z")
      ]
    ),
    .testTarget(
      name: "MargeloAnalyticsNativeTests",
      dependencies: ["MargeloAnalyticsNative"],
      path: "packages/ios-native-sdk/Tests/MargeloAnalyticsNativeTests",
      swiftSettings: labSettings
    )
  ]
)
