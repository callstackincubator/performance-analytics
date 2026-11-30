project(margeloanalyticsnative)
cmake_minimum_required(VERSION 3.9.0)

set(CMAKE_VERBOSE_MAKEFILE ON)
set(CMAKE_CXX_STANDARD 20)

set(android_files
  src/main/cpp/AnalyticsLoggerJNI.cpp
)

add_library(
  margeloanalyticsnative
  SHARED
  ${android_files}
)

add_library(callstackthreadbenchmark SHARED src/main/cpp/ThreadBenchmark.cpp)

# Ensure ELF LOAD segments are 16 KB aligned for Android 15+ requirements.
if(CMAKE_SYSTEM_NAME STREQUAL "Android")
  foreach(target margeloanalyticsnative callstackthreadbenchmark)
    target_link_options(
      ${target} PRIVATE
      "-Wl,-z,max-page-size=16384"
      "-Wl,-z,common-page-size=16384"
    )
  endforeach()
endif()

target_include_directories(
  margeloanalyticsnative
  PRIVATE
  src/main/cpp
)

find_library(LOG_LIB log)
find_package(fbjni REQUIRED CONFIG)

find_package(performance-analytics-core-cpp REQUIRED CONFIG)

target_link_libraries(
  margeloanalyticsnative
  performance-analytics-core-cpp::callstackperformanceanalyticscore
  ${LOG_LIB}
  android
)

target_link_libraries(callstackthreadbenchmark PRIVATE fbjni::fbjni)
