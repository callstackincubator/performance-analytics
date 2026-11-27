require "json"

package_path = File.join(__dir__, "..", "package.json")
package_json = File.read(package_path)
package = JSON.parse(package_json)

Pod::Spec.new do |s|
  s.name         = "CallstackPerformanceAnalytics"
  s.version      = package["version"]
  s.summary      = "Native iOS SDK for Callstack Performance Analytics"
  s.homepage     = package["homepage"]
  s.license      = { :type => package["license"], :file => "../LICENSE" }
  s.authors      = package["author"]

  s.platforms    = { :ios => "13.0" }
  s.swift_versions = ["5.9"]
  s.source       = {
    :git => "https://github.com/callstackincubator/performance-analytics.git",
    :tag => "v#{s.version}"
  }

  s.source_files = [
    "Sources/CallstackPerformanceAnalytics/**/*.swift",
    "ObjC/**/*.{h,m,mm}"
  ]

  s.public_header_files = [
    "ObjC/include/CallstackPerformanceAnalytics/CallstackPerformanceAnalyticsObjC.h",
    "ObjC/include/CallstackPerformanceAnalytics/MargeloMeasurementViewObjC.h"
  ]

  s.pod_target_xcconfig = {
    "DEFINES_MODULE" => "YES",
    "SWIFT_VERSION" => "5.9",
    "CLANG_CXX_LANGUAGE_STANDARD" => "c++20"
  }

  s.frameworks = ["UIKit", "BackgroundTasks"]
  s.libraries = ["z"]
end
