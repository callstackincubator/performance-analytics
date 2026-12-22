#include "InstallMargeloAnalyticsSdk.hpp"

#include "JSHeapInfoUseCase.hpp"
#include "PerformanceEntriesUseCase.hpp"
#include "StartupTimingUseCase.hpp"

#include <utility>

namespace margelo::analytics {

namespace {

JSHeapInfoUseCase& getJSHeapInfoUseCase() {
  static JSHeapInfoUseCase useCase;
  return useCase;
}

PerformanceEntriesUseCase& getPerformanceEntriesUseCase() {
  static PerformanceEntriesUseCase useCase;
  return useCase;
}

StartupTimingUseCase& getStartupTimingUseCase() {
  static StartupTimingUseCase useCase;
  return useCase;
}

} // namespace

void install(
    facebook::jsi::Runtime& runtime,
    const std::shared_ptr<facebook::react::CallInvoker>& callInvoker,
    bool collectEntries) {
  getJSHeapInfoUseCase().install(runtime, callInvoker);
  if (collectEntries) {
    getPerformanceEntriesUseCase().install();
  }
  getStartupTimingUseCase().install();
}

void stopCollectingEntries() {
  getPerformanceEntriesUseCase().stop();
}

bool getJSHeapInfoAsync(JSHeapInfoCallback callback) {
  return getJSHeapInfoUseCase().getHeapInfoAsync(std::move(callback));
}

JSHeapInfo getJSHeapInfoSnapshot() {
  return getJSHeapInfoUseCase().getHeapInfoSnapshot();
}

std::vector<PerformanceEntryRecord> drainPerformanceEntries() {
  return getPerformanceEntriesUseCase().drainEntries();
}

StartupTimingInfo getStartupTimingSnapshot() {
  return getStartupTimingUseCase().getSnapshot();
}

} // namespace margelo::analytics
