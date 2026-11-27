#include "AnalyticsLogger.hpp"

#include <jni.h>

#include <string>

using margelo::analytics::logger::LogLevel;

namespace {

std::string toStdString(JNIEnv* env, jstring value) {
  if (value == nullptr) {
    return "";
  }

  const char* chars = env->GetStringUTFChars(value, nullptr);
  if (chars == nullptr) {
    return "";
  }

  std::string result(chars);
  env->ReleaseStringUTFChars(value, chars);
  return result;
}

LogLevel toLogLevel(jint level) {
  switch (level) {
    case 0:
      return LogLevel::Debug;
    case 1:
      return LogLevel::Info;
    case 2:
      return LogLevel::Warn;
    case 3:
      return LogLevel::Error;
    default:
      return LogLevel::Info;
  }
}

} // namespace

extern "C" JNIEXPORT void JNICALL
Java_com_callstack_performanceanalytics_AnalyticsLogger_nativeLog(
    JNIEnv* env,
    jobject /* this */,
    jint level,
    jstring message) {
  margelo::analytics::logger::log(toLogLevel(level), toStdString(env, message));
}
