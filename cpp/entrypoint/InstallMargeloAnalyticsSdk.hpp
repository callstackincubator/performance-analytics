#pragma once

#include <ReactCommon/CallInvoker.h>
#include <jsi/jsi.h>

#include <functional>
#include <memory>
#include <string>
#include <unordered_map>

namespace margelo::analytics {

using JSHeapInfo = std::unordered_map<std::string, double>;
using JSHeapInfoCallback = std::function<void(JSHeapInfo)>;

void install(
    facebook::jsi::Runtime& runtime,
    const std::shared_ptr<facebook::react::CallInvoker>& callInvoker);
bool getJSHeapInfoAsync(JSHeapInfoCallback callback);
JSHeapInfo getJSHeapInfoSnapshot();

} // namespace margelo::analytics
