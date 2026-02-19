#include "StartupTimingUseCase.hpp"

#if __has_include(<cxxreact/ReactMarker.h>)
#define MARGELO_ANALYTICS_SDK_HAS_RN_STARTUP_LOGGER 1
#include <cxxreact/ReactMarker.h>
#else
#define MARGELO_ANALYTICS_SDK_HAS_RN_STARTUP_LOGGER 0
#endif

#include <algorithm>
#include <cmath>
#include <utility>

namespace margelo::analytics {

StartupTimingInfo StartupTimingUseCase::readSnapshot() const {
  StartupTimingInfo result;

#if MARGELO_ANALYTICS_SDK_HAS_RN_STARTUP_LOGGER
  auto& startupLogger = facebook::react::ReactMarker::StartupLogger::getInstance();

  const double appStartupStartTime = startupLogger.getAppStartupStartTime();
  const double initializeRuntimeStartTime = startupLogger.getInitReactRuntimeStartTime();
  const double runJSBundleStartTime = startupLogger.getRunJSBundleStartTime();
  const double appStartupEndTime = startupLogger.getAppStartupEndTime();

  if (!std::isnan(appStartupStartTime)) {
    result["reactNativeStartupStartTimeMs"] = appStartupStartTime;
  } else if (!std::isnan(initializeRuntimeStartTime)) {
    result["reactNativeStartupStartTimeMs"] = initializeRuntimeStartTime;
  }

  if (!std::isnan(initializeRuntimeStartTime)) {
    result["reactNativeStartupInitializeRuntimeStartTimeMs"] =
        initializeRuntimeStartTime;
  }

  if (!std::isnan(runJSBundleStartTime)) {
    result["reactNativeStartupExecuteJavaScriptBundleEntryPointStartTimeMs"] =
        runJSBundleStartTime;
  }

  if (!std::isnan(appStartupEndTime)) {
    result["reactNativeStartupEndTimeMs"] = appStartupEndTime;
  }

  const auto startTimeIt = result.find("reactNativeStartupStartTimeMs");
  const auto endTimeIt = result.find("reactNativeStartupEndTimeMs");
  if (startTimeIt != result.end() && endTimeIt != result.end()) {
    result["reactNativeStartupTotalDurationMs"] =
        std::max(0.0, endTimeIt->second - startTimeIt->second);
  }
#endif

  return result;
}

void StartupTimingUseCase::refreshSnapshot() {
  auto startupTiming = readSnapshot();
  std::lock_guard<std::mutex> lock(mutex_);
  cachedStartupTiming_ = std::move(startupTiming);
}

void StartupTimingUseCase::install() {
  refreshSnapshot();
}

StartupTimingInfo StartupTimingUseCase::getSnapshot() {
  auto startupTiming = readSnapshot();
  std::lock_guard<std::mutex> lock(mutex_);
  cachedStartupTiming_ = std::move(startupTiming);
  return cachedStartupTiming_;
}

} // namespace margelo::analytics
