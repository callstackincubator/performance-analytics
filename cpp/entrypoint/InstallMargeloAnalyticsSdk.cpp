#include "InstallMargeloAnalyticsSdk.hpp"
#include "AnalyticsLogger.hpp"
#include "../utils/ExceptionHelper.hpp"

#include <jsi/instrumentation.h>

#if __has_include(<react/performance/timeline/PerformanceEntry.h>) && \
    __has_include(<react/performance/timeline/PerformanceObserver.h>)
#define MARGELO_ANALYTICS_HAS_RN_PERFORMANCE_TIMELINE 1
#include <react/performance/timeline/PerformanceEntry.h>
#include <react/performance/timeline/PerformanceObserver.h>
namespace facebook::react {
class PerformanceEntryReporter {
 public:
  static std::shared_ptr<PerformanceEntryReporter>& getInstance();
  PerformanceObserverRegistry& getObserverRegistry();
};
} // namespace facebook::react
#else
#define MARGELO_ANALYTICS_HAS_RN_PERFORMANCE_TIMELINE 0
#endif

#if __has_include(<cxxreact/ReactMarker.h>)
#define MARGELO_ANALYTICS_HAS_RN_STARTUP_LOGGER 1
#include <cxxreact/ReactMarker.h>
#else
#define MARGELO_ANALYTICS_HAS_RN_STARTUP_LOGGER 0
#endif

#include <cmath>
#include <mutex>
#include <string>
#include <unordered_map>
#include <utility>
#include <vector>

namespace margelo::analytics {

namespace {

constexpr size_t MAX_BUFFERED_PERFORMANCE_ENTRIES = 2048;

std::mutex jsHeapInfoMutex;
std::weak_ptr<facebook::react::CallInvoker> jsCallInvoker;
JSHeapInfo cachedHeapInfo;
bool heapRefreshInFlight = false;

std::mutex performanceInfoMutex;
std::vector<PerformanceEntryRecord> bufferedPerformanceEntries;
StartupTimingInfo cachedStartupTiming;

#if MARGELO_ANALYTICS_HAS_RN_PERFORMANCE_TIMELINE
std::shared_ptr<facebook::react::PerformanceObserver> performanceObserver;
#endif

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

void pushBufferedPerformanceEntryLocked(PerformanceEntryRecord entry) {
  if (bufferedPerformanceEntries.size() >= MAX_BUFFERED_PERFORMANCE_ENTRIES) {
    const size_t overflowCount =
        bufferedPerformanceEntries.size() - MAX_BUFFERED_PERFORMANCE_ENTRIES + 1;
    bufferedPerformanceEntries.erase(
        bufferedPerformanceEntries.begin(),
        bufferedPerformanceEntries.begin() + overflowCount);
  }

  bufferedPerformanceEntries.push_back(std::move(entry));
}

#if MARGELO_ANALYTICS_HAS_RN_PERFORMANCE_TIMELINE
std::string toEntryTypeString(facebook::react::PerformanceEntryType type) {
  switch (type) {
    case facebook::react::PerformanceEntryType::MARK:
      return "mark";
    case facebook::react::PerformanceEntryType::MEASURE:
      return "measure";
    case facebook::react::PerformanceEntryType::EVENT:
      return "event";
    case facebook::react::PerformanceEntryType::LONGTASK:
      return "longtask";
    case facebook::react::PerformanceEntryType::RESOURCE:
      return "resource";
    case facebook::react::PerformanceEntryType::_NEXT:
      return "unknown";
  }
  return "unknown";
}

PerformanceEntryRecord serializePerformanceEntry(const facebook::react::PerformanceEntry& entry) {
  PerformanceEntryRecord record;
  std::visit(
      [&record](const auto& entryData) {
        record.name = entryData.name;
        record.entryType = toEntryTypeString(entryData.entryType);
        record.startTimeMs = entryData.startTime.toDOMHighResTimeStamp();
        record.durationMs = entryData.duration.toDOMHighResTimeStamp();
      },
      entry);

  if (std::holds_alternative<facebook::react::PerformanceEventTiming>(entry)) {
    const auto& eventEntry = std::get<facebook::react::PerformanceEventTiming>(entry);
    record.processingStartMs = eventEntry.processingStart.toDOMHighResTimeStamp();
    record.processingEndMs = eventEntry.processingEnd.toDOMHighResTimeStamp();
    record.taskEndTimeMs = eventEntry.taskEndTime.toDOMHighResTimeStamp();
    record.interactionId = static_cast<double>(eventEntry.interactionId);
  }

  if (std::holds_alternative<facebook::react::PerformanceResourceTiming>(entry)) {
    const auto& resourceEntry = std::get<facebook::react::PerformanceResourceTiming>(entry);
    record.fetchStartMs = resourceEntry.fetchStart.toDOMHighResTimeStamp();
    record.requestStartMs = resourceEntry.requestStart.toDOMHighResTimeStamp();
    if (resourceEntry.connectStart.has_value()) {
      record.connectStartMs = resourceEntry.connectStart->toDOMHighResTimeStamp();
    }
    if (resourceEntry.connectEnd.has_value()) {
      record.connectEndMs = resourceEntry.connectEnd->toDOMHighResTimeStamp();
    }
    if (resourceEntry.responseStart.has_value()) {
      record.responseStartMs = resourceEntry.responseStart->toDOMHighResTimeStamp();
    }
    if (resourceEntry.responseEnd.has_value()) {
      record.responseEndMs = resourceEntry.responseEnd->toDOMHighResTimeStamp();
    }
    record.responseStatusCode = static_cast<double>(resourceEntry.responseStatus);
    record.encodedBodySizeBytes = static_cast<double>(resourceEntry.encodedBodySize);
    record.decodedBodySizeBytes = static_cast<double>(resourceEntry.decodedBodySize);
  }

  return record;
}

void bufferObserverRecords() {
  std::lock_guard<std::mutex> lock(performanceInfoMutex);
  if (performanceObserver == nullptr) {
    return;
  }

  auto records = performanceObserver->takeRecords();
  if (records.empty()) {
    return;
  }

  for (const auto& record : records) {
    pushBufferedPerformanceEntryLocked(serializePerformanceEntry(record));
  }
}
#endif

void installPerformanceObserver() {
#if MARGELO_ANALYTICS_HAS_RN_PERFORMANCE_TIMELINE
  try {
    auto reporter = facebook::react::PerformanceEntryReporter::getInstance();
    auto observer = facebook::react::PerformanceObserver::create(
        reporter->getObserverRegistry(),
        []() {
          try {
            bufferObserverRecords();
          } catch (const std::exception& error) {
            utils::logException("Failed to buffer RN performance observer records", error);
          } catch (...) {
            utils::logUnknownException("Failed to buffer RN performance observer records");
          }
        });

    {
      std::lock_guard<std::mutex> lock(performanceInfoMutex);
      if (performanceObserver != nullptr) {
        performanceObserver->disconnect();
      }
      performanceObserver = observer;
    }

    const facebook::react::PerformanceObserverObserveSingleOptions bufferedObserveOptions{
        .buffered = true,
        .durationThreshold = facebook::react::HighResDuration::zero()};
    observer->observe(facebook::react::PerformanceEntryType::MARK, bufferedObserveOptions);
    observer->observe(facebook::react::PerformanceEntryType::MEASURE, bufferedObserveOptions);
    observer->observe(facebook::react::PerformanceEntryType::EVENT, bufferedObserveOptions);

    bufferObserverRecords();
  } catch (const std::exception& error) {
    utils::logException("Failed to install RN performance observer", error);
  } catch (...) {
    utils::logUnknownException("Failed to install RN performance observer");
  }
#endif
}

StartupTimingInfo readStartupTimingSnapshot() {
  StartupTimingInfo result;

#if MARGELO_ANALYTICS_HAS_RN_STARTUP_LOGGER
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

void refreshStartupTimingSnapshot() {
  auto startupTiming = readStartupTimingSnapshot();
  std::lock_guard<std::mutex> lock(performanceInfoMutex);
  cachedStartupTiming = std::move(startupTiming);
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

  {
    std::lock_guard<std::mutex> lock(jsHeapInfoMutex);
    jsCallInvoker = callInvoker;
    cachedHeapInfo = std::move(heapInfo);
  }

  installPerformanceObserver();
  refreshStartupTimingSnapshot();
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

std::vector<PerformanceEntryRecord> drainPerformanceEntries() {
  std::lock_guard<std::mutex> lock(performanceInfoMutex);
  std::vector<PerformanceEntryRecord> result;
  result.swap(bufferedPerformanceEntries);
  return result;
}

StartupTimingInfo getStartupTimingSnapshot() {
  std::lock_guard<std::mutex> lock(performanceInfoMutex);
  return cachedStartupTiming;
}

} // namespace margelo::analytics
