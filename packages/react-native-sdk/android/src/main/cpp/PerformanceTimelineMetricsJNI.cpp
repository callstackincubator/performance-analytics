#include "InstallMargeloAnalyticsSdk.hpp"
#include "AnalyticsLogger.hpp"

#include <fbjni/fbjni.h>
#include <jni.h>
#include <react/jni/ReadableNativeMap.h>

#include <folly/dynamic.h>
#include <exception>
#include <optional>
#include <string>

using margelo::analytics::logger::LogLevel;

namespace {

folly::dynamic serializePerformanceEntry(
    const margelo::analytics::PerformanceEntryRecord& entry) {
  folly::dynamic result = folly::dynamic::object();

  result["name"] = entry.name;
  result["entryType"] = entry.entryType;
  result["startTimeMs"] = entry.startTimeMs;
  result["durationMs"] = entry.durationMs;

  if (entry.detail.has_value()) {
    result["detail"] = *entry.detail;
  }

  auto putOptionalDouble =
      [&result](const char* key, const std::optional<double>& value) {
        if (value.has_value()) {
          result[key] = *value;
        }
      };

  putOptionalDouble("processingStartMs", entry.processingStartMs);
  putOptionalDouble("processingEndMs", entry.processingEndMs);
  putOptionalDouble("taskEndTimeMs", entry.taskEndTimeMs);
  putOptionalDouble("interactionId", entry.interactionId);
  putOptionalDouble("fetchStartMs", entry.fetchStartMs);
  putOptionalDouble("requestStartMs", entry.requestStartMs);
  putOptionalDouble("connectStartMs", entry.connectStartMs);
  putOptionalDouble("connectEndMs", entry.connectEndMs);
  putOptionalDouble("responseStartMs", entry.responseStartMs);
  putOptionalDouble("responseEndMs", entry.responseEndMs);
  putOptionalDouble("responseStatusCode", entry.responseStatusCode);
  putOptionalDouble("encodedBodySizeBytes", entry.encodedBodySizeBytes);
  putOptionalDouble("decodedBodySizeBytes", entry.decodedBodySizeBytes);

  return result;
}

facebook::jni::local_ref<facebook::jni::JObject> toHashMap(
    folly::dynamic dynamicValue,
    const char* context) {
  try {
    auto nativeMap =
        facebook::react::ReadableNativeMap::createWithContents(std::move(dynamicValue));
    static auto toHashMapMethod =
        facebook::react::ReadableNativeMap::javaClassStatic()
            ->getMethod<facebook::jni::local_ref<facebook::jni::JObject>()>(
                "toHashMap",
                "()Ljava/util/HashMap;");
    return toHashMapMethod(nativeMap);
  } catch (const std::exception& error) {
    margelo::analytics::logger::log(
        LogLevel::Error,
        std::string("Failed while ") + context + ": " + error.what());
  } catch (...) {
    margelo::analytics::logger::log(
        LogLevel::Error,
        std::string("Failed while ") + context +
            ": unknown non-std exception.");
  }

  return nullptr;
}

} // namespace

jobject nativeDrainEntries(
    JNIEnv* /* env */,
    jobject /* this */) {
  auto entries = margelo::analytics::drainPerformanceEntries();
  auto result =
      facebook::jni::JArrayList<facebook::jni::JObject>::create(
          static_cast<int>(entries.size()));

  for (const auto& entry : entries) {
    auto javaEntry = toHashMap(
        serializePerformanceEntry(entry),
        "serializing performance entry");
    if (javaEntry == nullptr) {
      continue;
    }
    result->add(javaEntry);
  }

  return result.release();
}

jobject nativeGetStartupTiming(
    JNIEnv* /* env */,
    jobject /* this */) {
  folly::dynamic startupTiming = folly::dynamic::object();
  for (const auto& entry : margelo::analytics::getStartupTimingSnapshot()) {
    startupTiming[entry.first] = entry.second;
  }

  auto result = toHashMap(
      std::move(startupTiming),
      "serializing startup timing map");
  if (result == nullptr) {
    result = toHashMap(
        folly::dynamic::object(),
        "serializing empty startup timing map");
  }
  return result.release();
}

namespace margelo::analytics {

void registerPerformanceTimelineMetricsNatives() {
  facebook::jni::registerNatives(
      "com/margeloanalyticssdk/PerformanceTimelineMetrics",
      {
          makeNativeMethod(
              "nativeDrainEntries",
              "()Ljava/util/List;",
              nativeDrainEntries),
          makeNativeMethod(
              "nativeGetStartupTiming",
              "()Ljava/util/Map;",
              nativeGetStartupTiming),
      });
}

} // namespace margelo::analytics
