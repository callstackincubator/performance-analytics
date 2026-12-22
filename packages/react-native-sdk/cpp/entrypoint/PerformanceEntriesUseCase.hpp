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

#if MARGELO_ANALYTICS_SDK_HAS_RN_PERFORMANCE_TIMELINE && \
    __has_include(<react/performance/timeline/PerformanceEntryReporterListeners.h>)
#define MARGELO_ANALYTICS_SDK_HAS_RN_PERFORMANCE_MEASURE_DETAILS 1
#include <react/performance/timeline/PerformanceEntryReporterListeners.h>
#else
#define MARGELO_ANALYTICS_SDK_HAS_RN_PERFORMANCE_MEASURE_DETAILS 0
#endif

namespace margelo::analytics {

#if MARGELO_ANALYTICS_SDK_HAS_RN_PERFORMANCE_MEASURE_DETAILS
class MeasureEntryListener;
#endif

class PerformanceEntriesUseCase {
 public:
  void install();
  void stop();
  std::vector<PerformanceEntryRecord> drainEntries();

 private:
  void pushBufferedEntryLocked(PerformanceEntryRecord entry);
  void bufferObserverRecords();
#if MARGELO_ANALYTICS_SDK_HAS_RN_PERFORMANCE_MEASURE_DETAILS
  friend class MeasureEntryListener;
  void bufferMeasureEntry(
      const facebook::react::PerformanceMeasure& entry,
      const std::optional<facebook::react::UserTimingDetailProvider>& detailProvider);
#endif

  std::mutex lifecycleMutex_;
  std::mutex mutex_;
  std::vector<PerformanceEntryRecord> bufferedEntries_;
#if MARGELO_ANALYTICS_SDK_HAS_RN_PERFORMANCE_TIMELINE
  std::shared_ptr<facebook::react::PerformanceObserver> observer_;
#endif
#if MARGELO_ANALYTICS_SDK_HAS_RN_PERFORMANCE_MEASURE_DETAILS
  std::unique_ptr<facebook::react::PerformanceEntryReporterEventListener>
      measureEntryListener_;
#endif
};

} // namespace margelo::analytics
