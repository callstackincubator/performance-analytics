require "json"

package = JSON.parse(
  File.read(File.join(__dir__, "..", "react-native-sdk", "package.json"))
)

Pod::Spec.new do |s|
  s.name         = "MargeloAnalyticsNative"
  s.version      = package["version"]
  s.summary      = "Native iOS SDK for Margelo mobile performance analytics"
  s.homepage     = package["homepage"]
  s.license      = { :type => package["license"], :file => "../../LICENSE" }
  s.authors      = package["author"]

  s.platforms    = { :ios => "13.0" }
  s.swift_versions = ["5.9"]
  s.source       = {
    :git => "https://github.com/margelo/perfkit-sdk.git",
    :tag => "v#{s.version}"
  }

  s.source_files = [
    "Sources/MargeloAnalyticsNative/**/*.swift",
    "ObjC/**/*.{h,m,mm}"
  ]

  s.public_header_files = [
    "ObjC/MargeloAnalyticsNativeObjC.h",
    "ObjC/MargeloMeasurementViewObjC.h"
  ]

  # Local-only lab mode (perfkit-cli): `PERFKIT_LAB=1 pod install` compiles the PERFKIT_LAB Swift
  # condition in. Without it the lab code path is dead and the SDK behaves exactly as a normal build.
  lab_conditions = ENV["PERFKIT_LAB"] == "1" ? " PERFKIT_LAB" : ""

  s.pod_target_xcconfig = {
    "DEFINES_MODULE" => "YES",
    "SWIFT_VERSION" => "5.9",
    "CLANG_CXX_LANGUAGE_STANDARD" => "c++20",
    "SWIFT_ACTIVE_COMPILATION_CONDITIONS" => "$(inherited)#{lab_conditions}"
  }

  s.frameworks = ["UIKit", "BackgroundTasks"]
  s.libraries = ["z"]
end
