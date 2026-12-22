#include "JMargeloAnalyticsSdkModule.hpp"
#include "InstallMargeloAnalyticsSdk.hpp"

#include <stdexcept>

namespace margelo::analytics {

jni::local_ref<JMargeloAnalyticsSdkModule::jhybriddata> JMargeloAnalyticsSdkModule::initHybrid(
    jni::alias_ref<JMargeloAnalyticsSdkModule::jhybridobject>) {
  return makeCxxInstance();
}

void JMargeloAnalyticsSdkModule::install(
    jlong runtimePointer,
    jni::alias_ref<facebook::react::CallInvokerHolder::javaobject> callInvokerHolder,
    jboolean collectEntries) {
  auto runtime = reinterpret_cast<facebook::jsi::Runtime*>(runtimePointer);
  if (runtime == nullptr) {
    throw std::invalid_argument("jsi::Runtime was null.");
  }

  if (callInvokerHolder == nullptr) {
    throw std::invalid_argument("CallInvokerHolder was null.");
  }

  auto callInvoker = callInvokerHolder->cthis()->getCallInvoker();
  if (callInvoker == nullptr) {
    throw std::invalid_argument("CallInvoker was null.");
  }

  margelo::analytics::install(*runtime, callInvoker, collectEntries);
}

void JMargeloAnalyticsSdkModule::stopCollectingEntries() {
  margelo::analytics::stopCollectingEntries();
}

void JMargeloAnalyticsSdkModule::registerNatives() {
  registerHybrid({
      makeNativeMethod("initHybrid", JMargeloAnalyticsSdkModule::initHybrid),
      makeNativeMethod("stopCollectingEntries", JMargeloAnalyticsSdkModule::stopCollectingEntries),
      makeNativeMethod("install", JMargeloAnalyticsSdkModule::install),
  });
}

} // namespace margelo::analytics
