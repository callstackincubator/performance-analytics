#include "JMargeloAnalyticsSdkModule.hpp"
#include "AnalyticsLogger.hpp"

#include <fbjni/fbjni.h>

#include <exception>
#include <string>

using margelo::analytics::logger::LogLevel;

namespace margelo::analytics {

void registerJSRuntimeMetricsNatives();
void registerPerformanceTimelineMetricsNatives();

} // namespace margelo::analytics

namespace {

void registerNativeBindings() {
  margelo::analytics::JMargeloAnalyticsSdkModule::registerNatives();
  margelo::analytics::registerJSRuntimeMetricsNatives();
  margelo::analytics::registerPerformanceTimelineMetricsNatives();
}

} // namespace

JNIEXPORT jint JNICALL JNI_OnLoad(JavaVM* vm, void*) {
  return facebook::jni::initialize(vm, [] {
    try {
      registerNativeBindings();
    } catch (const std::exception& error) {
      margelo::analytics::logger::log(
          LogLevel::Error,
          std::string("JNI_OnLoad native registration failed: ") + error.what());
      throw;
    } catch (...) {
      margelo::analytics::logger::log(
          LogLevel::Error,
          "JNI_OnLoad native registration failed: unknown non-std exception.");
      throw;
    }
  });
}
