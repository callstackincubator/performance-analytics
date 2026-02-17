#include "InstallMargeloAnalyticsSdk.hpp"
#include "AnalyticsLogger.hpp"

#include <fbjni/fbjni.h>
#include <jni.h>

#include <optional>
#include <string>

using margelo::analytics::logger::LogLevel;

namespace {

void clearPendingException(JNIEnv* env, const std::string& context) {
  if (!env->ExceptionCheck()) {
    return;
  }
  env->ExceptionClear();
  margelo::analytics::logger::log(
      LogLevel::Warn,
      "Cleared pending JNI exception while " + context + ".");
}

struct JavaCollectionRefs {
  jclass hashMapClass = nullptr;
  jmethodID hashMapInit = nullptr;
  jmethodID hashMapPut = nullptr;

  jclass arrayListClass = nullptr;
  jmethodID arrayListInit = nullptr;
  jmethodID arrayListAdd = nullptr;

  jclass doubleClass = nullptr;
  jmethodID doubleValueOf = nullptr;
};

bool resolveJavaCollectionRefs(JNIEnv* env, JavaCollectionRefs& refs) {
  refs.hashMapClass = env->FindClass("java/util/HashMap");
  if (refs.hashMapClass == nullptr) {
    clearPendingException(env, "resolving java.util.HashMap");
    return false;
  }

  refs.hashMapInit = env->GetMethodID(refs.hashMapClass, "<init>", "(I)V");
  refs.hashMapPut =
      env->GetMethodID(refs.hashMapClass, "put", "(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;");
  if (refs.hashMapInit == nullptr || refs.hashMapPut == nullptr) {
    clearPendingException(env, "resolving HashMap methods");
    return false;
  }

  refs.arrayListClass = env->FindClass("java/util/ArrayList");
  if (refs.arrayListClass == nullptr) {
    clearPendingException(env, "resolving java.util.ArrayList");
    return false;
  }

  refs.arrayListInit = env->GetMethodID(refs.arrayListClass, "<init>", "(I)V");
  refs.arrayListAdd = env->GetMethodID(refs.arrayListClass, "add", "(Ljava/lang/Object;)Z");
  if (refs.arrayListInit == nullptr || refs.arrayListAdd == nullptr) {
    clearPendingException(env, "resolving ArrayList methods");
    return false;
  }

  refs.doubleClass = env->FindClass("java/lang/Double");
  if (refs.doubleClass == nullptr) {
    clearPendingException(env, "resolving java.lang.Double");
    return false;
  }

  refs.doubleValueOf = env->GetStaticMethodID(refs.doubleClass, "valueOf", "(D)Ljava/lang/Double;");
  if (refs.doubleValueOf == nullptr) {
    clearPendingException(env, "resolving Double.valueOf(double)");
    return false;
  }

  return true;
}

jobject newHashMap(JNIEnv* env, const JavaCollectionRefs& refs, jint initialCapacity) {
  jobject map = env->NewObject(refs.hashMapClass, refs.hashMapInit, initialCapacity);
  if (map == nullptr) {
    clearPendingException(env, "creating HashMap instance");
  }
  return map;
}

jobject boxDouble(JNIEnv* env, const JavaCollectionRefs& refs, double value) {
  jobject boxed = env->CallStaticObjectMethod(refs.doubleClass, refs.doubleValueOf, static_cast<jdouble>(value));
  if (boxed == nullptr || env->ExceptionCheck()) {
    clearPendingException(env, "boxing Double value");
    return nullptr;
  }
  return boxed;
}

bool putObject(JNIEnv* env, const JavaCollectionRefs& refs, jobject map, const char* key, jobject value) {
  if (map == nullptr || value == nullptr) {
    return false;
  }

  jstring keyString = env->NewStringUTF(key);
  if (keyString == nullptr) {
    clearPendingException(env, "creating HashMap key string");
    return false;
  }

  env->CallObjectMethod(map, refs.hashMapPut, keyString, value);
  const bool success = !env->ExceptionCheck();
  if (!success) {
    clearPendingException(env, "calling HashMap.put");
  }

  env->DeleteLocalRef(keyString);
  return success;
}

bool putString(JNIEnv* env,
               const JavaCollectionRefs& refs,
               jobject map,
               const char* key,
               const std::string& value) {
  jstring valueString = env->NewStringUTF(value.c_str());
  if (valueString == nullptr) {
    clearPendingException(env, "creating HashMap string value");
    return false;
  }

  const bool success = putObject(env, refs, map, key, valueString);
  env->DeleteLocalRef(valueString);
  return success;
}

void putOptionalString(JNIEnv* env,
                       const JavaCollectionRefs& refs,
                       jobject map,
                       const char* key,
                       const std::optional<std::string>& value) {
  if (!value.has_value()) {
    return;
  }

  putString(env, refs, map, key, *value);
}

bool putDouble(JNIEnv* env,
               const JavaCollectionRefs& refs,
               jobject map,
               const char* key,
               double value) {
  jobject boxedValue = boxDouble(env, refs, value);
  if (boxedValue == nullptr) {
    return false;
  }

  const bool success = putObject(env, refs, map, key, boxedValue);
  env->DeleteLocalRef(boxedValue);
  return success;
}

void putOptionalDouble(JNIEnv* env,
                       const JavaCollectionRefs& refs,
                       jobject map,
                       const char* key,
                       const std::optional<double>& value) {
  if (!value.has_value()) {
    return;
  }

  putDouble(env, refs, map, key, *value);
}

jobject createJavaPerformanceEntry(
    JNIEnv* env,
    const JavaCollectionRefs& refs,
    const margelo::analytics::PerformanceEntryRecord& entry) {
  jobject result = newHashMap(env, refs, 20);
  if (result == nullptr) {
    return nullptr;
  }

  putString(env, refs, result, "name", entry.name);
  putString(env, refs, result, "entryType", entry.entryType);
  putDouble(env, refs, result, "startTimeMs", entry.startTimeMs);
  putDouble(env, refs, result, "durationMs", entry.durationMs);
  putOptionalString(env, refs, result, "detailJson", entry.detailJson);

  putOptionalDouble(env, refs, result, "processingStartMs", entry.processingStartMs);
  putOptionalDouble(env, refs, result, "processingEndMs", entry.processingEndMs);
  putOptionalDouble(env, refs, result, "taskEndTimeMs", entry.taskEndTimeMs);
  putOptionalDouble(env, refs, result, "interactionId", entry.interactionId);

  putOptionalDouble(env, refs, result, "fetchStartMs", entry.fetchStartMs);
  putOptionalDouble(env, refs, result, "requestStartMs", entry.requestStartMs);
  putOptionalDouble(env, refs, result, "connectStartMs", entry.connectStartMs);
  putOptionalDouble(env, refs, result, "connectEndMs", entry.connectEndMs);
  putOptionalDouble(env, refs, result, "responseStartMs", entry.responseStartMs);
  putOptionalDouble(env, refs, result, "responseEndMs", entry.responseEndMs);
  putOptionalDouble(env, refs, result, "responseStatusCode", entry.responseStatusCode);
  putOptionalDouble(env, refs, result, "encodedBodySizeBytes", entry.encodedBodySizeBytes);
  putOptionalDouble(env, refs, result, "decodedBodySizeBytes", entry.decodedBodySizeBytes);

  return result;
}

jobject createEmptyJavaList(JNIEnv* env, const JavaCollectionRefs& refs) {
  return env->NewObject(refs.arrayListClass, refs.arrayListInit, 0);
}

jobject createEmptyJavaMap(JNIEnv* env, const JavaCollectionRefs& refs) {
  return newHashMap(env, refs, 0);
}

} // namespace

jobject nativeDrainEntries(
    JNIEnv* env,
    jobject /* this */) {
  JavaCollectionRefs refs;
  if (!resolveJavaCollectionRefs(env, refs)) {
    margelo::analytics::logger::log(LogLevel::Error, "Failed to resolve Java collection refs.");
    return nullptr;
  }

  auto entries = margelo::analytics::drainPerformanceEntries();
  jobject result = env->NewObject(
      refs.arrayListClass,
      refs.arrayListInit,
      static_cast<jint>(entries.size()));
  if (result == nullptr) {
    clearPendingException(env, "creating ArrayList for performance entries");
    return createEmptyJavaList(env, refs);
  }

  for (const auto& entry : entries) {
    jobject javaEntry = createJavaPerformanceEntry(env, refs, entry);
    if (javaEntry == nullptr) {
      continue;
    }

    env->CallBooleanMethod(result, refs.arrayListAdd, javaEntry);
    if (env->ExceptionCheck()) {
      clearPendingException(env, "adding performance entry to ArrayList");
    }

    env->DeleteLocalRef(javaEntry);
  }

  return result;
}

jobject nativeGetStartupTiming(
    JNIEnv* env,
    jobject /* this */) {
  JavaCollectionRefs refs;
  if (!resolveJavaCollectionRefs(env, refs)) {
    margelo::analytics::logger::log(LogLevel::Error, "Failed to resolve Java collection refs.");
    return nullptr;
  }

  auto startupTiming = margelo::analytics::getStartupTimingSnapshot();
  jobject result = newHashMap(env, refs, static_cast<jint>(startupTiming.size()));
  if (result == nullptr) {
    return createEmptyJavaMap(env, refs);
  }

  for (const auto& entry : startupTiming) {
    putDouble(env, refs, result, entry.first.c_str(), entry.second);
  }

  return result;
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
