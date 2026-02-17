#pragma once

#include <ReactCommon/CallInvoker.h>
#include <jsi/jsi.h>

#include <memory>
#include <string>
#include <unordered_map>

namespace margelo::analytics {

void install(
    facebook::jsi::Runtime& runtime,
    const std::shared_ptr<facebook::react::CallInvoker>& callInvoker);
std::unordered_map<std::string, double> getJSHeapInfoSnapshot();

} // namespace margelo::analytics
