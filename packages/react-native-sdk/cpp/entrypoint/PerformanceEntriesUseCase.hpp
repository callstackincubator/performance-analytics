#pragma once

#include "InstallMargeloAnalyticsSdk.hpp"

#include <memory>
#include <mutex>
#include <vector>

#ifndef MARGELO_ANALYTICS_SDK_REACT_NATIVE_MINOR_VERSION
#define MARGELO_ANALYTICS_SDK_REACT_NATIVE_MINOR_VERSION 0
#endif

#define MARGELO_ANALYTICS_SDK_MIN_RN_MINOR_FOR_PERFORMANCE_TIMELINE 84

#if MARGELO_ANALYTICS_SDK_REACT_NATIVE_MINOR_VERSION >= \
        MARGELO_ANALYTICS_SDK_MIN_RN_MINOR_FOR_PERFORMANCE_TIMELINE && \
    __has_include(<react/performance/timeline/PerformanceEntry.h>) && \
    __has_include(<react/performance/timeline/PerformanceObserver.h>)
#define MARGELO_ANALYTICS_SDK_HAS_RN_PERFORMANCE_TIMELINE 1
#include <react/performance/timeline/PerformanceObserver.h>
#else
#define MARGELO_ANALYTICS_SDK_HAS_RN_PERFORMANCE_TIMELINE 0
#endif

namespace margelo::analytics {

class PerformanceEntriesUseCase {
 public:
  void install();
  std::vector<PerformanceEntryRecord> drainEntries();

 private:
  void pushBufferedEntryLocked(PerformanceEntryRecord entry);
  void bufferObserverRecords();

  std::mutex mutex_;
  std::vector<PerformanceEntryRecord> bufferedEntries_;
#if MARGELO_ANALYTICS_SDK_HAS_RN_PERFORMANCE_TIMELINE
  std::shared_ptr<facebook::react::PerformanceObserver> observer_;
#endif
};

} // namespace margelo::analytics
