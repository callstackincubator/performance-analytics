#pragma once

#include "AnalyticsLogger.hpp"

#include <exception>
#include <string>

namespace margelo::analytics::utils {

inline void logException(const std::string& context, const std::exception& error) {
  logger::log(logger::LogLevel::Error, context + ": " + error.what());
}

inline void logUnknownException(const std::string& context) {
  logger::log(logger::LogLevel::Error, context + ": unknown non-std exception.");
}

} // namespace margelo::analytics::utils
