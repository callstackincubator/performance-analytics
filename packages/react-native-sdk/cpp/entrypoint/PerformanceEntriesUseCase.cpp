#include "PerformanceEntriesUseCase.hpp"

#include "../utils/ExceptionHelper.hpp"

#if MARGELO_ANALYTICS_SDK_HAS_RN_PERFORMANCE_TIMELINE
#include <react/performance/timeline/PerformanceEntry.h>
namespace facebook::react {
class PerformanceEntryReporter {
 public:
  static std::shared_ptr<PerformanceEntryReporter>& getInstance();
  PerformanceObserverRegistry& getObserverRegistry();
};
} // namespace facebook::react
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

} // namespace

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

    {
      std::lock_guard<std::mutex> lock(mutex_);
      if (observer_ != nullptr) {
        observer_->disconnect();
      }
      observer_ = observer;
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

std::vector<PerformanceEntryRecord> PerformanceEntriesUseCase::drainEntries() {
  std::lock_guard<std::mutex> lock(mutex_);
  std::vector<PerformanceEntryRecord> result;
  result.swap(bufferedEntries_);
  return result;
}

} // namespace margelo::analytics
