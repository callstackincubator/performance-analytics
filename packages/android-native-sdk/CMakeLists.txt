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

# Ensure ELF LOAD segments are 16 KB aligned for Android 15+ requirements.
if(CMAKE_SYSTEM_NAME STREQUAL "Android")
  target_link_options(
    margeloanalyticsnative
    PRIVATE
    "-Wl,-z,max-page-size=16384"
    "-Wl,-z,common-page-size=16384"
  )
endif()

target_include_directories(
  margeloanalyticsnative
  PRIVATE
  src/main/cpp
)

find_library(LOG_LIB log)

find_package(analytics-sdk-core-cpp-local CONFIG QUIET)
if(TARGET analytics-sdk-core-cpp-local::margeloanalyticscore)
  set(MARGELO_ANALYTICS_CORE_CPP_TARGET analytics-sdk-core-cpp-local::margeloanalyticscore)
else()
  find_package(analytics-sdk-core-cpp REQUIRED CONFIG)
  set(MARGELO_ANALYTICS_CORE_CPP_TARGET analytics-sdk-core-cpp::margeloanalyticscore)
endif()

target_link_libraries(
  margeloanalyticsnative
  ${MARGELO_ANALYTICS_CORE_CPP_TARGET}
  ${LOG_LIB}
  android
)
