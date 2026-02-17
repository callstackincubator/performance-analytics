require "json"

package = JSON.parse(File.read(File.join(__dir__, "package.json")))

Pod::Spec.new do |s|
  s.name         = "MargeloAnalyticsSdk"
  s.version      = package["version"]
  s.summary      = package["description"]
  s.homepage     = package["homepage"]
  s.license      = package["license"]
  s.authors      = package["author"]

  s.platforms    = { :ios => min_ios_version_supported }
  s.source       = { :git => "https://github.com/hannojg/margelo-analytics-sdk.git", :tag => "#{s.version}" }

  s.source_files = [
    "cpp/**/*.{h,hpp}",
    "cpp/**/*.{c,cpp}",
    "ios/**/*.{h,m,mm,swift,cpp}"
  ]
  s.private_header_files = [
    "ios/MargeloAnalyticsSdk.h",
    "cpp/**/*.{h,hpp}"
  ]
  s.public_header_files = [
    "ios/JSRuntimeMetricsBridge.h"
  ]

  s.pod_target_xcconfig = {
    "CLANG_CXX_LANGUAGE_STANDARD" => "c++20"
  }

  s.dependency "React-jsi"
  s.dependency "React-callinvoker"

  install_modules_dependencies(s)
end
