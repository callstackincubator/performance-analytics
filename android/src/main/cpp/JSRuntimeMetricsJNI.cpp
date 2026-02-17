#include "InstallMargeloAnalyticsSdk.hpp"

#include <jni.h>

#include <string>

namespace {

jobject createJavaHeapInfoMap(JNIEnv* env, const margelo::analytics::JSHeapInfo& heapInfo) {
  jclass hashMapClass = env->FindClass("java/util/HashMap");
  jmethodID hashMapInit = env->GetMethodID(hashMapClass, "<init>", "(I)V");
  jobject result = env->NewObject(hashMapClass, hashMapInit, static_cast<jint>(heapInfo.size()));
  jmethodID hashMapPut =
      env->GetMethodID(hashMapClass, "put", "(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;");

  jclass doubleClass = env->FindClass("java/lang/Double");
  jmethodID doubleValueOf = env->GetStaticMethodID(doubleClass, "valueOf", "(D)Ljava/lang/Double;");

  for (const auto& entry : heapInfo) {
    jstring key = env->NewStringUTF(entry.first.c_str());
    jobject value = env->CallStaticObjectMethod(doubleClass, doubleValueOf, entry.second);
    env->CallObjectMethod(result, hashMapPut, key, value);
    env->DeleteLocalRef(key);
    env->DeleteLocalRef(value);
  }

  env->DeleteLocalRef(hashMapClass);
  env->DeleteLocalRef(doubleClass);

  return result;
}

void invokeHeapInfoCallback(JNIEnv* env, jobject callback, const margelo::analytics::JSHeapInfo& heapInfo) {
  jclass callbackClass = env->GetObjectClass(callback);
  jmethodID onHeapInfoMethod = env->GetMethodID(callbackClass, "onHeapInfo", "(Ljava/util/Map;)V");
  jobject heapInfoMap = createJavaHeapInfoMap(env, heapInfo);

  env->CallVoidMethod(callback, onHeapInfoMethod, heapInfoMap);
  if (env->ExceptionCheck()) {
    env->ExceptionClear();
  }

  env->DeleteLocalRef(heapInfoMap);
  env->DeleteLocalRef(callbackClass);
}

} // namespace

extern "C" JNIEXPORT void JNICALL
Java_com_margeloanalyticssdk_JSRuntimeMetrics_nativeGetHeapInfoAsync(
    JNIEnv* env,
    jobject /* this */,
    jobject callback) {
  if (callback == nullptr) {
    return;
  }

  JavaVM* javaVm = nullptr;
  if (env->GetJavaVM(&javaVm) != JNI_OK || javaVm == nullptr) {
    invokeHeapInfoCallback(env, callback, {});
    return;
  }

  jobject callbackGlobal = env->NewGlobalRef(callback);
  if (callbackGlobal == nullptr) {
    invokeHeapInfoCallback(env, callback, {});
    return;
  }

  const bool scheduled = margelo::analytics::getJSHeapInfoAsync(
      [javaVm, callbackGlobal](margelo::analytics::JSHeapInfo heapInfo) {
        JNIEnv* callbackEnv = nullptr;
        bool didAttachCurrentThread = false;

        const jint getEnvResult = javaVm->GetEnv(reinterpret_cast<void**>(&callbackEnv), JNI_VERSION_1_6);
        if (getEnvResult == JNI_EDETACHED) {
          if (javaVm->AttachCurrentThread(&callbackEnv, nullptr) != JNI_OK || callbackEnv == nullptr) {
            return;
          }
          didAttachCurrentThread = true;
        } else if (getEnvResult != JNI_OK || callbackEnv == nullptr) {
          return;
        }

        invokeHeapInfoCallback(callbackEnv, callbackGlobal, heapInfo);
        callbackEnv->DeleteGlobalRef(callbackGlobal);
        if (didAttachCurrentThread) {
          javaVm->DetachCurrentThread();
        }
      });

  if (!scheduled) {
    invokeHeapInfoCallback(env, callbackGlobal, {});
    env->DeleteGlobalRef(callbackGlobal);
  }
}
