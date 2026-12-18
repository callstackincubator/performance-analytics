// swift-tools-version: 6.0
import Foundation
import PackageDescription

// `CALLSTACK_REGRESSION_LAB=1` compiles in the local-only lab mode (see LabMode.swift); off by default.
let labSettings: [SwiftSetting] = ProcessInfo.processInfo.environment["CALLSTACK_REGRESSION_LAB"] == "1"
  ? [.define("CALLSTACK_REGRESSION_LAB")] : []

// React Native links this package at build/generated/autolinking/libs/<name>.
// Its per-app codegen package supplies the matching React headers and generated spec.
let package = Package(
  name: "CallstackPerformanceAnalyticsReactNative",
  platforms: [.iOS(.v15)],
  products: [
    .library(
      name: "CallstackPerformanceAnalyticsReactNative",
      targets: ["CallstackPerformanceAnalyticsReactNative"]
    )
  ],
  dependencies: [
    .package(name: "React-GeneratedCode", path: "../../../ios")
  ],
  targets: [
    .target(
      name: "CallstackPerformanceAnalytics",
      path: "apple/Sources/CallstackPerformanceAnalytics",
      swiftSettings: labSettings,
      linkerSettings: [.linkedLibrary("z")]
    ),
    .target(
      name: "PerformanceAnalyticsObjC",
      dependencies: ["CallstackPerformanceAnalytics"],
      path: "apple/ObjC",
      publicHeadersPath: "include"
    ),
    .target(
      name: "CallstackPerformanceAnalyticsReactNative",
      dependencies: [
        "PerformanceAnalyticsObjC",
        .product(name: "ReactCodegen", package: "React-GeneratedCode")
      ],
      path: ".",
      sources: ["cpp", "ios"],
      publicHeadersPath: "ios",
      cxxSettings: [
        .headerSearchPath("cpp/logging"),
        .define("RCT_NEW_ARCH_ENABLED", to: "1"),
        .define("DEBUG", .when(configuration: .debug)),
        .define("NDEBUG", .when(configuration: .release))
      ]
    )
  ],
  swiftLanguageModes: [.v5],
  cxxLanguageStandard: .cxx20
)
