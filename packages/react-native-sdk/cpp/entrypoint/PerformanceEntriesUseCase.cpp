#include "PerformanceEntriesUseCase.hpp"

#include "../utils/ExceptionHelper.hpp"

#if MARGELO_ANALYTICS_SDK_HAS_RN_PERFORMANCE_TIMELINE
#include <react/performance/timeline/PerformanceEntry.h>
#include <react/performance/timeline/PerformanceEntryReporter.h>
#endif

#include <string>
#include <utility>
#include <variant>

namespace margelo::analytics {

namespace {

constexpr size_t MAX_BUFFERED_PERFORMANCE_ENTRIES = 2048;

#if MARGELO_ANALYTICS_SDK_HAS_RN_PERFORMANCE_TIMELINE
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
#endif

#if MARGELO_ANALYTICS_SDK_HAS_RN_PERFORMANCE_MEASURE_DETAILS
std::optional<folly::dynamic> resolveMeasureDetail(
    const std::optional<facebook::react::UserTimingDetailProvider>& detailProvider) {
  if (!detailProvider.has_value() || !(*detailProvider)) {
    return std::nullopt;
  }

  auto detail = (*detailProvider)();
  if (detail.isNull()) {
    return std::nullopt;
  }

  return detail;
}
#endif

} // namespace

#if MARGELO_ANALYTICS_SDK_HAS_RN_PERFORMANCE_MEASURE_DETAILS
class MeasureEntryListener final
    : public facebook::react::PerformanceEntryReporterEventListener {
 public:
  explicit MeasureEntryListener(PerformanceEntriesUseCase& owner) : owner_(owner) {}

  void onMeasureEntry(
      const facebook::react::PerformanceMeasure& entry,
      const std::optional<facebook::react::UserTimingDetailProvider>& detailProvider) override {
    owner_.bufferMeasureEntry(entry, detailProvider);
  }

 private:
  PerformanceEntriesUseCase& owner_;
};
#endif

void PerformanceEntriesUseCase::pushBufferedEntryLocked(PerformanceEntryRecord entry) {
  if (bufferedEntries_.size() >= MAX_BUFFERED_PERFORMANCE_ENTRIES) {
    const size_t overflowCount =
        bufferedEntries_.size() - MAX_BUFFERED_PERFORMANCE_ENTRIES + 1;
    bufferedEntries_.erase(
        bufferedEntries_.begin(),
        bufferedEntries_.begin() + overflowCount);
  }

  bufferedEntries_.push_back(std::move(entry));
}

#if MARGELO_ANALYTICS_SDK_HAS_RN_PERFORMANCE_MEASURE_DETAILS
void PerformanceEntriesUseCase::bufferMeasureEntry(
    const facebook::react::PerformanceMeasure& entry,
    const std::optional<facebook::react::UserTimingDetailProvider>& detailProvider) {
  try {
    PerformanceEntryRecord record;
    record.name = entry.name;
    record.entryType = toEntryTypeString(entry.entryType);
    record.startTimeMs = entry.startTime.toDOMHighResTimeStamp();
    record.durationMs = entry.duration.toDOMHighResTimeStamp();
    record.detail = resolveMeasureDetail(detailProvider);

    std::lock_guard<std::mutex> lock(mutex_);
    if (measureEntryListener_ != nullptr) {
      pushBufferedEntryLocked(std::move(record));
    }
  } catch (const std::exception& error) {
    utils::logException("Failed to buffer RN performance measure entry", error);
  } catch (...) {
    utils::logUnknownException("Failed to buffer RN performance measure entry");
  }
}
#endif

void PerformanceEntriesUseCase::bufferObserverRecords() {
#if MARGELO_ANALYTICS_SDK_HAS_RN_PERFORMANCE_TIMELINE
  std::lock_guard<std::mutex> lock(mutex_);
  if (observer_ == nullptr) {
    return;
  }

  auto records = observer_->takeRecords();
  if (records.empty()) {
    return;
  }

  for (const auto& record : records) {
#if MARGELO_ANALYTICS_SDK_HAS_RN_PERFORMANCE_MEASURE_DETAILS
    if (measureEntryListener_ != nullptr &&
        std::holds_alternative<facebook::react::PerformanceMeasure>(record)) {
      // Measures are captured via onMeasureEntry so we can include detail.
      continue;
    }
#endif
    pushBufferedEntryLocked(serializePerformanceEntry(record));
  }
#endif
}

void PerformanceEntriesUseCase::install() {
#if MARGELO_ANALYTICS_SDK_HAS_RN_PERFORMANCE_TIMELINE
  try {
    auto reporter = facebook::react::PerformanceEntryReporter::getInstance();
    auto observer = facebook::react::PerformanceObserver::create(
        reporter->getObserverRegistry(),
        [this]() {
          try {
            bufferObserverRecords();
          } catch (const std::exception& error) {
            utils::logException("Failed to buffer RN performance observer records", error);
          } catch (...) {
            utils::logUnknownException("Failed to buffer RN performance observer records");
          }
        });
#if MARGELO_ANALYTICS_SDK_HAS_RN_PERFORMANCE_MEASURE_DETAILS
    auto nextMeasureEntryListener = std::make_unique<MeasureEntryListener>(*this);
    std::unique_ptr<facebook::react::PerformanceEntryReporterEventListener>
        previousMeasureEntryListener;
    facebook::react::PerformanceEntryReporterEventListener* nextMeasureEntryListenerRaw = nullptr;
#endif

    {
      std::lock_guard<std::mutex> lock(mutex_);
      if (observer_ != nullptr) {
        observer_->disconnect();
      }
#if MARGELO_ANALYTICS_SDK_HAS_RN_PERFORMANCE_MEASURE_DETAILS
      previousMeasureEntryListener = std::move(measureEntryListener_);
      measureEntryListener_ = std::move(nextMeasureEntryListener);
      nextMeasureEntryListenerRaw = measureEntryListener_.get();
#endif
      observer_ = observer;
    }

#if MARGELO_ANALYTICS_SDK_HAS_RN_PERFORMANCE_MEASURE_DETAILS
    if (previousMeasureEntryListener != nullptr) {
      reporter->removeEventListener(previousMeasureEntryListener.get());
    }
    if (nextMeasureEntryListenerRaw != nullptr) {
      reporter->addEventListener(nextMeasureEntryListenerRaw);
    }
#endif

    const facebook::react::PerformanceObserverObserveSingleOptions bufferedObserveOptions{
        .buffered = false,
        .durationThreshold = facebook::react::HighResDuration::zero()};
    observer->observe(facebook::react::PerformanceEntryType::MARK, bufferedObserveOptions);
#if !MARGELO_ANALYTICS_SDK_HAS_RN_PERFORMANCE_MEASURE_DETAILS
    observer->observe(facebook::react::PerformanceEntryType::MEASURE, bufferedObserveOptions);
#endif
    observer->observe(facebook::react::PerformanceEntryType::EVENT, bufferedObserveOptions);

    bufferObserverRecords();
  } catch (const std::exception& error) {
    utils::logException("Failed to install RN performance observer", error);
  } catch (...) {
    utils::logUnknownException("Failed to install RN performance observer");
  }
#endif
}

void PerformanceEntriesUseCase::stop() {
#if MARGELO_ANALYTICS_SDK_HAS_RN_PERFORMANCE_TIMELINE
  std::unique_lock<std::mutex> lock(mutex_);
  auto observer = std::move(observer_);
#if MARGELO_ANALYTICS_SDK_HAS_RN_PERFORMANCE_MEASURE_DETAILS
  auto listener = std::move(measureEntryListener_);
#endif
  bufferedEntries_.clear();
  lock.unlock();
  if (observer != nullptr) {
    observer->disconnect();
  }
#if MARGELO_ANALYTICS_SDK_HAS_RN_PERFORMANCE_MEASURE_DETAILS
  if (listener != nullptr) {
    auto reporter = facebook::react::PerformanceEntryReporter::getInstance();
    reporter->removeEventListener(listener.get());
  }
#endif
#endif
}

std::vector<PerformanceEntryRecord> PerformanceEntriesUseCase::drainEntries() {
  std::lock_guard<std::mutex> lock(mutex_);
  std::vector<PerformanceEntryRecord> result;
  result.swap(bufferedEntries_);
  return result;
}

} // namespace margelo::analytics
