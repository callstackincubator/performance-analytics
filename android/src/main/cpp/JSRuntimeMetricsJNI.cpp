#include "InstallMargeloAnalyticsSdk.hpp"

#include <jni.h>

extern "C" JNIEXPORT jobject JNICALL
Java_com_margeloanalyticssdk_JSRuntimeMetrics_nativeGetHeapInfo(JNIEnv* env, jobject /* this */) {
  auto heapInfo = margelo::analytics::getJSHeapInfoSnapshot();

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
