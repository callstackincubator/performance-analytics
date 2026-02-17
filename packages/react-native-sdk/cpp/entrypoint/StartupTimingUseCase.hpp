#pragma once

#include "InstallMargeloAnalyticsSdk.hpp"

#include <mutex>

namespace margelo::analytics {

class StartupTimingUseCase {
 public:
  void install();
  StartupTimingInfo getSnapshot();

 private:
  StartupTimingInfo readSnapshot() const;
  void refreshSnapshot();

  std::mutex mutex_;
  StartupTimingInfo cachedStartupTiming_;
};

} // namespace margelo::analytics
