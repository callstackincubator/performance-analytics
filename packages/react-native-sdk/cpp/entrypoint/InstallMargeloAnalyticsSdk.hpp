#pragma once

#include <ReactCommon/CallInvoker.h>
#include <folly/dynamic.h>
#include <jsi/jsi.h>

#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <unordered_map>
#include <vector>

namespace margelo::analytics {

using JSHeapInfo = std::unordered_map<std::string, double>;
using JSHeapInfoCallback = std::function<void(JSHeapInfo)>;
using StartupTimingInfo = std::unordered_map<std::string, double>;

struct PerformanceEntryRecord {
  std::string name;
  std::string entryType;
  double startTimeMs = 0.0;
  double durationMs = 0.0;
  std::optional<folly::dynamic> detail = std::nullopt;
  std::optional<double> processingStartMs = std::nullopt;
  std::optional<double> processingEndMs = std::nullopt;
  std::optional<double> taskEndTimeMs = std::nullopt;
  std::optional<double> interactionId = std::nullopt;
  std::optional<double> fetchStartMs = std::nullopt;
  std::optional<double> requestStartMs = std::nullopt;
  std::optional<double> connectStartMs = std::nullopt;
  std::optional<double> connectEndMs = std::nullopt;
  std::optional<double> responseStartMs = std::nullopt;
  std::optional<double> responseEndMs = std::nullopt;
  std::optional<double> responseStatusCode = std::nullopt;
  std::optional<double> encodedBodySizeBytes = std::nullopt;
  std::optional<double> decodedBodySizeBytes = std::nullopt;
};

/// `collectEntries`: buffer the app's performance entries for `drainPerformanceEntries`. Off in lab mode, which never drains them: its own
/// observer (labEvents.ts) streams the marks and measures.
void install(
    facebook::jsi::Runtime& runtime,
    const std::shared_ptr<facebook::react::CallInvoker>& callInvoker,
    bool collectEntries);
void stopCollectingEntries();
bool getJSHeapInfoAsync(JSHeapInfoCallback callback);
JSHeapInfo getJSHeapInfoSnapshot();
std::vector<PerformanceEntryRecord> drainPerformanceEntries();
StartupTimingInfo getStartupTimingSnapshot();

} // namespace margelo::analytics
