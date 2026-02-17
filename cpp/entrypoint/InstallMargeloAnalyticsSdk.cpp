#include "InstallMargeloAnalyticsSdk.hpp"
#include "AnalyticsLogger.hpp"
#include "../utils/ExceptionHelper.hpp"

#include <jsi/instrumentation.h>

#include <mutex>
#include <string>
#include <unordered_map>
#include <utility>

namespace margelo::analytics {

namespace {

std::mutex jsHeapInfoMutex;
std::weak_ptr<facebook::react::CallInvoker> jsCallInvoker;
JSHeapInfo cachedHeapInfo;
bool heapRefreshInFlight = false;

JSHeapInfo readHeapInfo(facebook::jsi::Runtime& runtime) {
  auto heapInfo = runtime.instrumentation().getHeapInfo(false);
  JSHeapInfo serializedHeapInfo;
  serializedHeapInfo.reserve(heapInfo.size());

  for (const auto& entry : heapInfo) {
    serializedHeapInfo[entry.first] = static_cast<double>(entry.second);
  }

  return serializedHeapInfo;
}

void refreshCachedHeapInfo(facebook::jsi::Runtime& runtime) {
  auto heapInfo = readHeapInfo(runtime);
  std::lock_guard<std::mutex> lock(jsHeapInfoMutex);
  cachedHeapInfo = std::move(heapInfo);
  heapRefreshInFlight = false;
}

} // namespace

void install(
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

  std::lock_guard<std::mutex> lock(jsHeapInfoMutex);
  jsCallInvoker = callInvoker;
  cachedHeapInfo = std::move(heapInfo);
}

bool getJSHeapInfoAsync(JSHeapInfoCallback callback) {
  std::shared_ptr<facebook::react::CallInvoker> callInvoker;
  {
    std::lock_guard<std::mutex> lock(jsHeapInfoMutex);
    callInvoker = jsCallInvoker.lock();
  }
  if (callInvoker == nullptr) {
    logger::log(logger::LogLevel::Warn, "Cannot read JS heap info async: CallInvoker is null.");
    return false;
  }

  try {
    callInvoker->invokeAsync([callback = std::move(callback)](facebook::jsi::Runtime& runtime) mutable {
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
        std::lock_guard<std::mutex> lock(jsHeapInfoMutex);
        cachedHeapInfo = heapInfo;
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

JSHeapInfo getJSHeapInfoSnapshot() {
  std::shared_ptr<facebook::react::CallInvoker> callInvoker;
  JSHeapInfo snapshot;
  bool shouldScheduleRefresh = false;

  {
    std::lock_guard<std::mutex> lock(jsHeapInfoMutex);
    snapshot = cachedHeapInfo;
    callInvoker = jsCallInvoker.lock();
    if (callInvoker != nullptr && !heapRefreshInFlight) {
      heapRefreshInFlight = true;
      shouldScheduleRefresh = true;
    }
  }

  if (!shouldScheduleRefresh || callInvoker == nullptr) {
    return snapshot;
  }

  try {
    callInvoker->invokeAsync([](facebook::jsi::Runtime& runtime) {
      try {
        refreshCachedHeapInfo(runtime);
      } catch (const std::exception& error) {
        utils::logException("Failed to refresh cached JS heap info", error);
        std::lock_guard<std::mutex> lock(jsHeapInfoMutex);
        heapRefreshInFlight = false;
      } catch (...) {
        utils::logUnknownException("Failed to refresh cached JS heap info");
        std::lock_guard<std::mutex> lock(jsHeapInfoMutex);
        heapRefreshInFlight = false;
      }
    });
  } catch (const std::exception& error) {
    utils::logException("Failed to schedule cached JS heap refresh", error);
    std::lock_guard<std::mutex> lock(jsHeapInfoMutex);
    heapRefreshInFlight = false;
  } catch (...) {
    utils::logUnknownException("Failed to schedule cached JS heap refresh");
    std::lock_guard<std::mutex> lock(jsHeapInfoMutex);
    heapRefreshInFlight = false;
  }

  return snapshot;
}

} // namespace margelo::analytics
