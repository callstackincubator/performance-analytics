#pragma once

#include "InstallMargeloAnalyticsSdk.hpp"

#include <memory>
#include <mutex>
#include <vector>

#if __has_include(<react/performance/timeline/PerformanceEntry.h>) && \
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
