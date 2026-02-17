project(margeloanalyticscore)
cmake_minimum_required(VERSION 3.9.0)

set(CMAKE_VERBOSE_MAKEFILE ON)
set(CMAKE_CXX_STANDARD 20)

add_library(
  margeloanalyticscore
  STATIC
  logging/AnalyticsLogger.cpp
)

target_include_directories(
  margeloanalyticscore
  PUBLIC
  logging
)

find_library(LOG_LIB log)

target_link_libraries(
  margeloanalyticscore
  PUBLIC
  ${LOG_LIB}
)
