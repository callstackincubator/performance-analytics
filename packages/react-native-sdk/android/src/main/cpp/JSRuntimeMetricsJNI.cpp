#include "InstallMargeloAnalyticsSdk.hpp"
#include "AnalyticsLogger.hpp"

#include <fbjni/fbjni.h>
#include <jni.h>

#include <string>

namespace {

using margelo::analytics::logger::LogLevel;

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

void clearPendingException(JNIEnv* env, const std::string& context) {
  if (!env->ExceptionCheck()) {
    return;
  }
  env->ExceptionClear();
  margelo::analytics::logger::log(
      LogLevel::Warn,
      "Cleared pending JNI exception while " + context + ".");
}

std::string throwableToString(JNIEnv* env, jthrowable throwable) {
  if (throwable == nullptr) {
    return "unknown Java exception";
  }

  jclass throwableClass = env->GetObjectClass(throwable);
  if (throwableClass == nullptr) {
    clearPendingException(env, "resolving Throwable class");
    return "unknown Java exception";
  }

  jmethodID toStringMethod = env->GetMethodID(throwableClass, "toString", "()Ljava/lang/String;");
  if (toStringMethod == nullptr) {
    clearPendingException(env, "resolving Throwable.toString()");
    env->DeleteLocalRef(throwableClass);
    return "unknown Java exception";
  }

  jstring throwableString =
      static_cast<jstring>(env->CallObjectMethod(throwable, toStringMethod));
  if (env->ExceptionCheck()) {
    clearPendingException(env, "calling Throwable.toString()");
    env->DeleteLocalRef(throwableClass);
    return "unknown Java exception";
  }

  std::string result = toStdString(env, throwableString);
  env->DeleteLocalRef(throwableString);
  env->DeleteLocalRef(throwableClass);

  if (result.empty()) {
    return "unknown Java exception";
  }
  return result;
}

jobject createJavaHeapInfoMap(JNIEnv* env, const margelo::analytics::JSHeapInfo& heapInfo) {
  jclass hashMapClass = env->FindClass("java/util/HashMap");
  if (hashMapClass == nullptr) {
    clearPendingException(env, "resolving java.util.HashMap");
    margelo::analytics::logger::log(LogLevel::Error, "Failed to resolve java.util.HashMap.");
    return nullptr;
  }

  jmethodID hashMapInit = env->GetMethodID(hashMapClass, "<init>", "(I)V");
  if (hashMapInit == nullptr) {
    clearPendingException(env, "resolving HashMap constructor");
    margelo::analytics::logger::log(LogLevel::Error, "Failed to resolve HashMap(int) constructor.");
    env->DeleteLocalRef(hashMapClass);
    return nullptr;
  }

  jobject result = env->NewObject(hashMapClass, hashMapInit, static_cast<jint>(heapInfo.size()));
  if (result == nullptr) {
    clearPendingException(env, "creating HashMap instance");
    margelo::analytics::logger::log(LogLevel::Error, "Failed to allocate HashMap for JS heap info.");
    env->DeleteLocalRef(hashMapClass);
    return nullptr;
  }

  jmethodID hashMapPut =
      env->GetMethodID(hashMapClass, "put", "(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;");
  if (hashMapPut == nullptr) {
    clearPendingException(env, "resolving HashMap.put()");
    margelo::analytics::logger::log(LogLevel::Error, "Failed to resolve HashMap.put().");
    env->DeleteLocalRef(hashMapClass);
    env->DeleteLocalRef(result);
    return nullptr;
  }

  jclass doubleClass = env->FindClass("java/lang/Double");
  if (doubleClass == nullptr) {
    clearPendingException(env, "resolving java.lang.Double");
    margelo::analytics::logger::log(LogLevel::Error, "Failed to resolve java.lang.Double.");
    env->DeleteLocalRef(hashMapClass);
    env->DeleteLocalRef(result);
    return nullptr;
  }

  jmethodID doubleValueOf = env->GetStaticMethodID(doubleClass, "valueOf", "(D)Ljava/lang/Double;");
  if (doubleValueOf == nullptr) {
    clearPendingException(env, "resolving Double.valueOf()");
    margelo::analytics::logger::log(LogLevel::Error, "Failed to resolve Double.valueOf(double).");
    env->DeleteLocalRef(hashMapClass);
    env->DeleteLocalRef(doubleClass);
    env->DeleteLocalRef(result);
    return nullptr;
  }

  for (const auto& entry : heapInfo) {
    jstring key = env->NewStringUTF(entry.first.c_str());
    if (key == nullptr) {
      clearPendingException(env, "allocating heap info key string");
      margelo::analytics::logger::log(LogLevel::Warn, "Skipping JS heap key due to string allocation failure.");
      continue;
    }

    jobject value = env->CallStaticObjectMethod(doubleClass, doubleValueOf, entry.second);
    if (value == nullptr || env->ExceptionCheck()) {
      clearPendingException(env, "boxing heap info value");
      margelo::analytics::logger::log(LogLevel::Warn, "Skipping JS heap key due to Double.valueOf failure.");
      env->DeleteLocalRef(key);
      continue;
    }

    env->CallObjectMethod(result, hashMapPut, key, value);
    if (env->ExceptionCheck()) {
      clearPendingException(env, "inserting JS heap key into HashMap");
      margelo::analytics::logger::log(LogLevel::Warn, "Failed to insert JS heap key into HashMap.");
    }
    env->DeleteLocalRef(key);
    env->DeleteLocalRef(value);
  }

  env->DeleteLocalRef(hashMapClass);
  env->DeleteLocalRef(doubleClass);

  return result;
}

void invokeHeapInfoCallback(JNIEnv* env, jobject callback, const margelo::analytics::JSHeapInfo& heapInfo) {
  jclass callbackClass = env->GetObjectClass(callback);
  if (callbackClass == nullptr) {
    clearPendingException(env, "resolving HeapInfoCallback class");
    margelo::analytics::logger::log(LogLevel::Error, "Failed to resolve HeapInfoCallback class.");
    return;
  }

  jmethodID onHeapInfoMethod = env->GetMethodID(callbackClass, "onHeapInfo", "(Ljava/util/Map;)V");
  if (onHeapInfoMethod == nullptr) {
    clearPendingException(env, "resolving HeapInfoCallback.onHeapInfo(Map)");
    margelo::analytics::logger::log(LogLevel::Error, "Failed to resolve HeapInfoCallback.onHeapInfo(Map).");
    env->DeleteLocalRef(callbackClass);
    return;
  }

  jobject heapInfoMap = createJavaHeapInfoMap(env, heapInfo);
  if (heapInfoMap == nullptr) {
    margelo::analytics::logger::log(LogLevel::Warn, "Using null heap map when invoking HeapInfoCallback.");
  }

  env->CallVoidMethod(callback, onHeapInfoMethod, heapInfoMap);
  if (env->ExceptionCheck()) {
    jthrowable throwable = env->ExceptionOccurred();
    env->ExceptionClear();
    const std::string throwableMessage = throwableToString(env, throwable);
    margelo::analytics::logger::log(
        LogLevel::Error,
        "HeapInfoCallback.onHeapInfo(Map) threw Java exception: " + throwableMessage);
    if (throwable != nullptr) {
      env->DeleteLocalRef(throwable);
    }
  }

  if (heapInfoMap != nullptr) {
    env->DeleteLocalRef(heapInfoMap);
  }
  env->DeleteLocalRef(callbackClass);
}

} // namespace

void nativeGetHeapInfoAsync(
    JNIEnv* env,
    jobject /* this */,
    jobject callback) {
  if (callback == nullptr) {
    margelo::analytics::logger::log(LogLevel::Warn, "nativeGetHeapInfoAsync called with null callback.");
    return;
  }

  JavaVM* javaVm = nullptr;
  if (env->GetJavaVM(&javaVm) != JNI_OK || javaVm == nullptr) {
    margelo::analytics::logger::log(LogLevel::Error, "Failed to resolve JavaVM in nativeGetHeapInfoAsync.");
    invokeHeapInfoCallback(env, callback, {});
    return;
  }

  jobject callbackGlobal = env->NewGlobalRef(callback);
  if (callbackGlobal == nullptr) {
    clearPendingException(env, "creating global callback ref");
    margelo::analytics::logger::log(LogLevel::Error, "Failed to create global callback ref.");
    invokeHeapInfoCallback(env, callback, {});
    return;
  }

  const bool scheduled = margelo::analytics::getJSHeapInfoAsync(
      [javaVm, callbackGlobal](margelo::analytics::JSHeapInfo heapInfo) {
        JNIEnv* callbackEnv = nullptr;
        bool didAttachCurrentThread = false;

        const jint getEnvResult =
            javaVm->GetEnv(reinterpret_cast<void**>(&callbackEnv), JNI_VERSION_1_6);
        if (getEnvResult != JNI_OK || callbackEnv == nullptr) {
          if (javaVm->AttachCurrentThread(&callbackEnv, nullptr) != JNI_OK || callbackEnv == nullptr) {
            margelo::analytics::logger::log(
                LogLevel::Error,
                "Failed to attach native thread to JVM for JS heap callback.");
            return;
          }
          didAttachCurrentThread = true;
        }

        invokeHeapInfoCallback(callbackEnv, callbackGlobal, heapInfo);
        callbackEnv->DeleteGlobalRef(callbackGlobal);
        if (didAttachCurrentThread) {
          javaVm->DetachCurrentThread();
        }
      });

  if (!scheduled) {
    margelo::analytics::logger::log(
        LogLevel::Warn,
        "JS heap request could not be scheduled on JS thread. Returning empty heap info.");
    invokeHeapInfoCallback(env, callbackGlobal, {});
    env->DeleteGlobalRef(callbackGlobal);
  }
}

namespace margelo::analytics {

void registerJSRuntimeMetricsNatives() {
  facebook::jni::registerNatives(
      "com/margeloanalyticssdk/JSRuntimeMetrics",
      {makeNativeMethod(
          "nativeGetHeapInfoAsync",
          "(Lcom/margeloanalyticssdk/HeapInfoCallback;)V",
          nativeGetHeapInfoAsync)});
}

} // namespace margelo::analytics
