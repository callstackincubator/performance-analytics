#pragma once

#include <ReactCommon/CallInvokerHolder.h>
#include <fbjni/fbjni.h>
#include <jsi/jsi.h>

namespace margelo::analytics {

using namespace facebook;

class JMargeloAnalyticsSdkModule final : public jni::HybridClass<JMargeloAnalyticsSdkModule> {
public:
  static auto constexpr kJavaDescriptor = "Lcom/margeloanalyticssdk/MargeloAnalyticsSdkModule;";

private:
  explicit JMargeloAnalyticsSdkModule() = default;
  static jni::local_ref<jhybriddata> initHybrid(jni::alias_ref<jhybridobject> javaThis);
  void stopCollectingEntries();
  void install(
      jlong runtimePointer,
      jni::alias_ref<react::CallInvokerHolder::javaobject> callInvokerHolder,
      jboolean collectEntries);

private:
  using HybridBase::HybridBase;
  friend HybridBase;

public:
  static void registerNatives();
};

} // namespace margelo::analytics
