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
    :git => "https://github.com/hannojg/margelo-analytics-sdk.git",
    :tag => "v#{s.version}"
  }

  s.source_files = [
    "Sources/MargeloAnalyticsNative/**/*.swift",
    "ObjC/**/*.{h,m,mm}"
  ]

  s.public_header_files = [
    "ObjC/MargeloAnalyticsNativeObjC.h",
    "ObjC/MargeloTTIMeasurementViewObjC.h"
  ]

  s.pod_target_xcconfig = {
    "DEFINES_MODULE" => "YES",
    "SWIFT_VERSION" => "5.9",
    "CLANG_CXX_LANGUAGE_STANDARD" => "c++20"
  }

  s.frameworks = ["UIKit", "BackgroundTasks"]
  s.libraries = ["z"]
end
