project(margeloanalyticssdk)
cmake_minimum_required(VERSION 3.9.0)

set(CMAKE_VERBOSE_MAKEFILE ON)
set(CMAKE_CXX_STANDARD 20)

set(shared_files
  ../cpp/entrypoint/InstallMargeloAnalyticsSdk.cpp
  ../cpp/logging/AnalyticsLogger.cpp
)

set(android_files
  src/main/cpp/AnalyticsLoggerJNI.cpp
  src/main/cpp/JMargeloAnalyticsSdkModule.cpp
  src/main/cpp/JNIOnLoad.cpp
  src/main/cpp/JSRuntimeMetricsJNI.cpp
  src/main/cpp/PerformanceTimelineMetricsJNI.cpp
)

add_library(
  margeloanalyticssdk
  SHARED
  ${shared_files}
  ${android_files}
)

# Ensure ELF LOAD segments are 16 KB aligned for Android 15+ requirements.
if(CMAKE_SYSTEM_NAME STREQUAL "Android")
  target_link_options(
    margeloanalyticssdk
    PRIVATE
    "-Wl,-z,max-page-size=16384"
    "-Wl,-z,common-page-size=16384"
  )
endif()

target_include_directories(
  margeloanalyticssdk
  PRIVATE
  ../cpp/entrypoint
  ../cpp/logging
  src/main/cpp
)

find_library(LOG_LIB log)
find_package(fbjni REQUIRED CONFIG)
find_package(ReactAndroid REQUIRED CONFIG)

target_link_libraries(
  margeloanalyticssdk
  ${LOG_LIB}
  android
  fbjni::fbjni
  ReactAndroid::jsi
)

if(ReactAndroid_VERSION_MINOR GREATER_EQUAL 76)
  target_link_libraries(
    margeloanalyticssdk
    ReactAndroid::reactnative
  )
else()
  target_link_libraries(
    margeloanalyticssdk
    ReactAndroid::react_nativemodule_core
    ReactAndroid::turbomodulejsijni
  )
endif()
