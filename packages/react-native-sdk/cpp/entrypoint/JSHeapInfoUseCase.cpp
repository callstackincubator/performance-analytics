#include "JSHeapInfoUseCase.hpp"

#include "../utils/ExceptionHelper.hpp"

#include <jsi/instrumentation.h>

#include <utility>

namespace margelo::analytics {

JSHeapInfo JSHeapInfoUseCase::readHeapInfo(facebook::jsi::Runtime& runtime) const {
  auto heapInfo = runtime.instrumentation().getHeapInfo(false);
  JSHeapInfo serializedHeapInfo;
  serializedHeapInfo.reserve(heapInfo.size());

  for (const auto& entry : heapInfo) {
    serializedHeapInfo[entry.first] = static_cast<double>(entry.second);
  }

  return serializedHeapInfo;
}

void JSHeapInfoUseCase::refreshCachedHeapInfo(facebook::jsi::Runtime& runtime) {
  auto heapInfo = readHeapInfo(runtime);
  std::lock_guard<std::mutex> lock(mutex_);
  cachedHeapInfo_ = std::move(heapInfo);
  heapRefreshInFlight_ = false;
}

void JSHeapInfoUseCase::install(
    facebook::jsi::Runtime& runtime,
    const std::shared_ptr<facebook::react::CallInvoker>& callInvoker) {
  JSHeapInfo heapInfo;
  try {
    heapInfo = readHeapInfo(runtime);
  } catch (const std::exception& error) {
    utils::logException("Failed to read initial JS heap info during install()", error);
    heapInfo.clear();
  } catch (...) {
    utils::logUnknownException("Failed to read initial JS heap info during install()");
    heapInfo.clear();
  }

  {
    std::lock_guard<std::mutex> lock(mutex_);
    callInvoker_ = callInvoker;
    cachedHeapInfo_ = std::move(heapInfo);
  }
}

bool JSHeapInfoUseCase::getHeapInfoAsync(JSHeapInfoCallback callback) {
  std::shared_ptr<facebook::react::CallInvoker> callInvoker;
  {
    std::lock_guard<std::mutex> lock(mutex_);
    callInvoker = callInvoker_.lock();
  }
  if (callInvoker == nullptr) {
    logger::log(logger::LogLevel::Warn, "Cannot read JS heap info async: CallInvoker is null.");
    return false;
  }

  try {
    callInvoker->invokeAsync([this, callback = std::move(callback)](facebook::jsi::Runtime& runtime) mutable {
      JSHeapInfo heapInfo;
      try {
        heapInfo = readHeapInfo(runtime);
      } catch (const std::exception& error) {
        utils::logException("Failed to read JS heap info in async JS task", error);
        heapInfo.clear();
      } catch (...) {
        utils::logUnknownException("Failed to read JS heap info in async JS task");
        heapInfo.clear();
      }

      {
        std::lock_guard<std::mutex> lock(mutex_);
        cachedHeapInfo_ = heapInfo;
      }

      callback(std::move(heapInfo));
    });
    return true;
  } catch (const std::exception& error) {
    utils::logException("Failed to schedule async JS heap read", error);
    return false;
  } catch (...) {
    utils::logUnknownException("Failed to schedule async JS heap read");
    return false;
  }
}

JSHeapInfo JSHeapInfoUseCase::getHeapInfoSnapshot() {
  std::shared_ptr<facebook::react::CallInvoker> callInvoker;
  JSHeapInfo snapshot;
  bool shouldScheduleRefresh = false;

  {
    std::lock_guard<std::mutex> lock(mutex_);
    snapshot = cachedHeapInfo_;
    callInvoker = callInvoker_.lock();
    if (callInvoker != nullptr && !heapRefreshInFlight_) {
      heapRefreshInFlight_ = true;
      shouldScheduleRefresh = true;
    }
  }

  if (!shouldScheduleRefresh || callInvoker == nullptr) {
    return snapshot;
  }

  try {
    callInvoker->invokeAsync([this](facebook::jsi::Runtime& runtime) {
      try {
        refreshCachedHeapInfo(runtime);
      } catch (const std::exception& error) {
        utils::logException("Failed to refresh cached JS heap info", error);
        std::lock_guard<std::mutex> lock(mutex_);
        heapRefreshInFlight_ = false;
      } catch (...) {
        utils::logUnknownException("Failed to refresh cached JS heap info");
        std::lock_guard<std::mutex> lock(mutex_);
        heapRefreshInFlight_ = false;
      }
    });
  } catch (const std::exception& error) {
    utils::logException("Failed to schedule cached JS heap refresh", error);
    std::lock_guard<std::mutex> lock(mutex_);
    heapRefreshInFlight_ = false;
  } catch (...) {
    utils::logUnknownException("Failed to schedule cached JS heap refresh");
    std::lock_guard<std::mutex> lock(mutex_);
    heapRefreshInFlight_ = false;
  }

  return snapshot;
}

} // namespace margelo::analytics
