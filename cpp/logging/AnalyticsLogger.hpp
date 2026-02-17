#pragma once

#include <string>

namespace margelo::analytics::logger {

enum class LogLevel : int {
  Debug = 0,
  Info = 1,
  Warn = 2,
  Error = 3,
};

void log(LogLevel level, const std::string& message);

} // namespace margelo::analytics::logger
