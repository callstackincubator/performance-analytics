#include "AnalyticsLogger.hpp"

#if defined(__ANDROID__)
#include <android/log.h>
#endif

#include <cstdio>

namespace margelo::analytics::logger {

namespace {

constexpr const char* TAG = "MargeloAnalyticsSdk";

#if !defined(__ANDROID__)
const char* levelToString(LogLevel level) {
  switch (level) {
    case LogLevel::Debug:
      return "DEBUG";
    case LogLevel::Info:
      return "INFO";
    case LogLevel::Warn:
      return "WARN";
    case LogLevel::Error:
      return "ERROR";
    default:
      return "INFO";
  }
}
#endif

#if defined(__ANDROID__)
int levelToAndroidPriority(LogLevel level) {
  switch (level) {
    case LogLevel::Debug:
      return ANDROID_LOG_DEBUG;
    case LogLevel::Info:
      return ANDROID_LOG_INFO;
    case LogLevel::Warn:
      return ANDROID_LOG_WARN;
    case LogLevel::Error:
      return ANDROID_LOG_ERROR;
    default:
      return ANDROID_LOG_INFO;
  }
}
#endif

} // namespace

void log(LogLevel level, const std::string& message) {
#if defined(__ANDROID__)
  __android_log_print(levelToAndroidPriority(level), TAG, "%s", message.c_str());
#else
  std::fprintf(stderr, "[%s][%s] %s\n", TAG, levelToString(level), message.c_str());
#endif
}

} // namespace margelo::analytics::logger
