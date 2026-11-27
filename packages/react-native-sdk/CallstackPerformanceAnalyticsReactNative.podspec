require "json"
require_relative "./scripts/margelo_analytics_sdk_utils"

package = JSON.parse(File.read(File.join(__dir__, "package.json")))

react_native_pods_available = defined?(min_ios_version_supported) && defined?(install_modules_dependencies)
ios_min_version = react_native_pods_available ? min_ios_version_supported : "13.0"
analytics_sdk_config = react_native_pods_available ? margelo_analytics_find_config() : { :react_native_minor_version => 0 }
version_flags = "-DMARGELO_ANALYTICS_SDK_REACT_NATIVE_MINOR_VERSION=#{analytics_sdk_config[:react_native_minor_version]}"

Pod::Spec.new do |s|
  s.name         = "CallstackPerformanceAnalyticsReactNative"
  s.version      = package["version"]
  s.summary      = package["description"]
  s.homepage     = package["homepage"]
  s.license      = { :type => package["license"], :file => "LICENSE" }
  s.authors      = package["author"]

  s.platforms    = { :ios => ios_min_version }
  s.swift_versions = ["5.9"]
  s.source       = {
    :git => "https://github.com/margelo/perfkit-sdk.git",
    :tag => "v#{s.version}"
  }

  if react_native_pods_available
    s.source_files = [
      "cpp/**/*.{h,hpp}",
      "cpp/**/*.{c,cpp}",
      "ios/**/*.{h,m,mm,cpp}"
    ]

    s.private_header_files = [
      "ios/MargeloAnalyticsSdk.h",
      "cpp/**/*.{h,hpp}"
    ]

    s.public_header_files = [
      "ios/JSRuntimeMetricsBridge.h"
    ]
  else
    s.source_files = [
      "ios/MargeloAnalyticsSdkLintStub.m"
    ]
  end

  s.pod_target_xcconfig = {
    "CLANG_CXX_LANGUAGE_STANDARD" => "c++20",
    "OTHER_CFLAGS" => "$(inherited) #{version_flags}"
  }

  s.dependency "CallstackPerformanceAnalytics", s.version.to_s
  install_modules_dependencies(s) if react_native_pods_available
end
