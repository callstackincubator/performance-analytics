#pragma once

#include "InstallMargeloAnalyticsSdk.hpp"

#include <ReactCommon/CallInvoker.h>
#include <jsi/jsi.h>

#include <memory>
#include <mutex>

namespace margelo::analytics {

class JSHeapInfoUseCase {
 public:
  void install(
      facebook::jsi::Runtime& runtime,
      const std::shared_ptr<facebook::react::CallInvoker>& callInvoker);
  bool getHeapInfoAsync(JSHeapInfoCallback callback);
  JSHeapInfo getHeapInfoSnapshot();

 private:
  JSHeapInfo readHeapInfo(facebook::jsi::Runtime& runtime) const;
  void refreshCachedHeapInfo(facebook::jsi::Runtime& runtime);

  std::mutex mutex_;
  std::weak_ptr<facebook::react::CallInvoker> callInvoker_;
  JSHeapInfo cachedHeapInfo_;
  bool heapRefreshInFlight_ = false;
};

} // namespace margelo::analytics
