project(margeloanalyticssdk)
cmake_minimum_required(VERSION 3.9.0)

set(CMAKE_VERBOSE_MAKEFILE ON)
set(CMAKE_CXX_STANDARD 20)

set(shared_files
  ../cpp/entrypoint/InstallMargeloAnalyticsSdk.cpp
  ../cpp/entrypoint/JSHeapInfoUseCase.cpp
  ../cpp/entrypoint/PerformanceEntriesUseCase.cpp
  ../cpp/entrypoint/StartupTimingUseCase.cpp
)

set(android_files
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

if(NOT DEFINED MARGELO_ANALYTICS_SDK_REACT_NATIVE_MINOR_VERSION)
  set(MARGELO_ANALYTICS_SDK_REACT_NATIVE_MINOR_VERSION 0)
endif()

target_compile_definitions(
  margeloanalyticssdk
  PRIVATE
  MARGELO_ANALYTICS_SDK_REACT_NATIVE_MINOR_VERSION=${MARGELO_ANALYTICS_SDK_REACT_NATIVE_MINOR_VERSION}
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
  ../cpp/utils
  src/main/cpp
)

find_library(LOG_LIB log)
find_package(fbjni REQUIRED CONFIG)
find_package(ReactAndroid REQUIRED CONFIG)

find_package(analytics-sdk-core-cpp-local CONFIG QUIET)
if(TARGET analytics-sdk-core-cpp-local::margeloanalyticscore)
  set(MARGELO_ANALYTICS_CORE_CPP_TARGET analytics-sdk-core-cpp-local::margeloanalyticscore)
else()
  find_package(analytics-sdk-core-cpp REQUIRED CONFIG)
  set(MARGELO_ANALYTICS_CORE_CPP_TARGET analytics-sdk-core-cpp::margeloanalyticscore)
endif()

target_link_libraries(
  margeloanalyticssdk
  ${LOG_LIB}
  android
  ${MARGELO_ANALYTICS_CORE_CPP_TARGET}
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
