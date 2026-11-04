#import "MargeloAnalyticsSdk.h"

#include <exception>

#if __has_include(<MargeloAnalyticsNative/MargeloAnalyticsNativeObjC.h>)
#import <MargeloAnalyticsNative/MargeloAnalyticsNativeObjC.h>
#import "RNRuntimeMetricsProvider.h"
#define HAS_ANALYTICS_NATIVE 1
#else
#define HAS_ANALYTICS_NATIVE 0
#endif

#if __has_include(<MargeloAnalyticsNative/MargeloTTIMeasurementViewObjC.h>)
#import <MargeloAnalyticsNative/MargeloTTIMeasurementViewObjC.h>
#define HAS_TTI_VIEW 1
#else
#define HAS_TTI_VIEW 0
#endif

#ifdef RCT_NEW_ARCH_ENABLED
#import "../cpp/entrypoint/InstallMargeloAnalyticsSdk.hpp"

#import <ReactCommon/CallInvoker.h>
#import <ReactCommon/RCTTurboModuleWithJSIBindings.h>
#import <react/utils/FollyConvert.h>

@interface MargeloAnalyticsSdk () <RCTTurboModuleWithJSIBindings>
@end
#endif

static NSNotificationName const MargeloAnalyticsJavaScriptDidLoadNotification =
    @"RCTJavaScriptDidLoadNotification";
static NSNotificationName const MargeloAnalyticsContentDidAppearNotification =
    @"RCTContentDidAppearNotification";

namespace {

#ifdef RCT_NEW_ARCH_ENABLED
NSDictionary<NSString *, NSNumber *> *serializeHeapInfo(const margelo::analytics::JSHeapInfo& heapInfo) {
  NSMutableDictionary<NSString *, NSNumber *> *result =
      [NSMutableDictionary dictionaryWithCapacity:heapInfo.size()];

  for (const auto& entry : heapInfo) {
    NSString *key = [NSString stringWithUTF8String:entry.first.c_str()];
    if (key == nil) {
      continue;
    }
    result[key] = @(entry.second);
  }

  return result;
}

NSDictionary<NSString *, NSNumber *> *serializeStartupTiming(
    const margelo::analytics::StartupTimingInfo& startupTiming) {
  NSMutableDictionary<NSString *, NSNumber *> *result =
      [NSMutableDictionary dictionaryWithCapacity:startupTiming.size()];

  for (const auto& entry : startupTiming) {
    NSString *key = [NSString stringWithUTF8String:entry.first.c_str()];
    if (key == nil) {
      continue;
    }
    result[key] = @(entry.second);
  }

  return result;
}

NSArray<NSDictionary<NSString *, id> *> *serializePerformanceEntries(
    const std::vector<margelo::analytics::PerformanceEntryRecord>& entries) {
  NSMutableArray<NSDictionary<NSString *, id> *> *result =
      [NSMutableArray arrayWithCapacity:entries.size()];

  for (const auto& entry : entries) {
    NSMutableDictionary<NSString *, id> *entryDict =
        [NSMutableDictionary dictionaryWithCapacity:18];

    NSString *name = [NSString stringWithUTF8String:entry.name.c_str()];
    NSString *entryType = [NSString stringWithUTF8String:entry.entryType.c_str()];
    if (name != nil) {
      entryDict[@"name"] = name;
    }
    if (entryType != nil) {
      entryDict[@"entryType"] = entryType;
    }
    entryDict[@"startTimeMs"] = @(entry.startTimeMs);
    entryDict[@"durationMs"] = @(entry.durationMs);

    if (entry.detail.has_value()) {
      id detail = facebook::react::convertFollyDynamicToId(*entry.detail);
      if (detail != nil && detail != [NSNull null]) {
        entryDict[@"detail"] = detail;
      }
    }

    auto setOptionalNumber = [&](NSString *key, const std::optional<double>& value) {
      if (!value.has_value()) {
        return;
      }
      entryDict[key] = @(*value);
    };

    setOptionalNumber(@"processingStartMs", entry.processingStartMs);
    setOptionalNumber(@"processingEndMs", entry.processingEndMs);
    setOptionalNumber(@"taskEndTimeMs", entry.taskEndTimeMs);
    setOptionalNumber(@"interactionId", entry.interactionId);
    setOptionalNumber(@"fetchStartMs", entry.fetchStartMs);
    setOptionalNumber(@"requestStartMs", entry.requestStartMs);
    setOptionalNumber(@"connectStartMs", entry.connectStartMs);
    setOptionalNumber(@"connectEndMs", entry.connectEndMs);
    setOptionalNumber(@"responseStartMs", entry.responseStartMs);
    setOptionalNumber(@"responseEndMs", entry.responseEndMs);
    setOptionalNumber(@"responseStatusCode", entry.responseStatusCode);
    setOptionalNumber(@"encodedBodySizeBytes", entry.encodedBodySizeBytes);
    setOptionalNumber(@"decodedBodySizeBytes", entry.decodedBodySizeBytes);

    [result addObject:entryDict];
  }

  return result;
}
#endif

} // namespace

NSDictionary<NSString *, NSNumber *> *MargeloAnalyticsGetJSHeapInfo(void) {
#ifdef RCT_NEW_ARCH_ENABLED
  return serializeHeapInfo(margelo::analytics::getJSHeapInfoSnapshot());
#else
  return @{};
#endif
}

void MargeloAnalyticsGetJSHeapInfoAsync(MargeloAnalyticsHeapInfoCallback callback) {
  if (callback == nil) {
    return;
  }

#ifdef RCT_NEW_ARCH_ENABLED
  MargeloAnalyticsHeapInfoCallback callbackCopy = [callback copy];
  const bool scheduled = margelo::analytics::getJSHeapInfoAsync(
      [callbackCopy](margelo::analytics::JSHeapInfo heapInfo) {
        callbackCopy(serializeHeapInfo(heapInfo));
      });
  if (!scheduled) {
    callbackCopy(@{});
  }
#else
  callback(@{});
#endif
}

NSArray<NSDictionary<NSString *, id> *> *MargeloAnalyticsDrainPerformanceEntries(void) {
#ifdef RCT_NEW_ARCH_ENABLED
  return serializePerformanceEntries(margelo::analytics::drainPerformanceEntries());
#else
  return @[];
#endif
}

NSDictionary<NSString *, NSNumber *> *MargeloAnalyticsGetStartupTiming(void) {
#ifdef RCT_NEW_ARCH_ENABLED
  return serializeStartupTiming(margelo::analytics::getStartupTimingSnapshot());
#else
  return @{};
#endif
}

@implementation MargeloAnalyticsSdk {
  id _Nullable _javaScriptDidLoadObserver;
  id _Nullable _contentDidAppearObserver;
  id _Nullable _autoTTIObserver;
  bool _didInstallStartupTimingObservers;
  bool _didInjectAutoTTI;
#ifdef RCT_NEW_ARCH_ENABLED
  bool _didInstallCppBindings;
  NSString* _Nullable _installErrorMessage;
  facebook::jsi::Runtime* _runtime;
  std::weak_ptr<facebook::react::CallInvoker> _callInvoker;
#endif
}

#ifdef RCT_NEW_ARCH_ENABLED
- (BOOL)ensureCppBindingsInstalled
{
  if (_didInstallCppBindings) {
    return YES;
  }

  if (_runtime == nullptr) {
    _installErrorMessage = @"JSI runtime was null.";
    return NO;
  }

  std::shared_ptr<facebook::react::CallInvoker> callInvoker = _callInvoker.lock();
  if (callInvoker == nullptr) {
    _installErrorMessage = @"CallInvoker was null.";
    return NO;
  }

  try {
    margelo::analytics::install(*_runtime, callInvoker);
    _didInstallCppBindings = true;
    _installErrorMessage = nil;
    return YES;
  } catch (const std::exception& error) {
    _installErrorMessage = [NSString stringWithUTF8String:error.what()];
    return NO;
  } catch (...) {
    _installErrorMessage = @"Unknown non-std error while installing C++ bindings.";
    return NO;
  }
}

- (void)installJSIBindingsWithRuntime:(facebook::jsi::Runtime&)runtime
                        callInvoker:(const std::shared_ptr<facebook::react::CallInvoker>&)callInvoker
{
  _callInvoker = callInvoker;
  _runtime = &runtime;
  [self ensureCppBindingsInstalled];
}
#endif

- (void)dealloc
{
  [self removeStartupTimingObservers];
  if (_autoTTIObserver) {
    [[NSNotificationCenter defaultCenter] removeObserver:_autoTTIObserver];
    _autoTTIObserver = nil;
  }
}

- (void)installStartupTimingObserversIfNeeded
{
#if HAS_ANALYTICS_NATIVE
  if (_didInstallStartupTimingObservers) {
    return;
  }

  _didInstallStartupTimingObservers = true;
  NSNotificationCenter *notificationCenter = [NSNotificationCenter defaultCenter];
  __weak MargeloAnalyticsSdk *weakSelf = self;
  _javaScriptDidLoadObserver =
      [notificationCenter addObserverForName:MargeloAnalyticsJavaScriptDidLoadNotification
                                      object:nil
                                       queue:nil
                                  usingBlock:^(__unused NSNotification *notification) {
                                    [weakSelf handleReactNativeStartupSignal];
                                  }];
  _contentDidAppearObserver =
      [notificationCenter addObserverForName:MargeloAnalyticsContentDidAppearNotification
                                      object:nil
                                       queue:nil
                                  usingBlock:^(__unused NSNotification *notification) {
                                    [weakSelf handleReactNativeStartupSignal];
                                  }];
#endif
}

- (void)removeStartupTimingObservers
{
  NSNotificationCenter *notificationCenter = [NSNotificationCenter defaultCenter];
  if (_javaScriptDidLoadObserver != nil) {
    [notificationCenter removeObserver:_javaScriptDidLoadObserver];
    _javaScriptDidLoadObserver = nil;
  }
  if (_contentDidAppearObserver != nil) {
    [notificationCenter removeObserver:_contentDidAppearObserver];
    _contentDidAppearObserver = nil;
  }
}

- (void)handleReactNativeStartupSignal
{
#if HAS_ANALYTICS_NATIVE
  [[MargeloAnalyticsNativeObjC shared] attemptRecordStartupTimingIfNeeded];
#endif
}

- (void)setup:(NSString *)host
apiKey:(NSString *)apiKey
sampleIntervalMs:(double)sampleIntervalMs
enableBackgroundSampling:(BOOL)enableBackgroundSampling
autoInjectTTI:(BOOL)autoInjectTTI
enableTouchTracking:(BOOL)enableTouchTracking
{
#ifdef RCT_NEW_ARCH_ENABLED
  if (![self ensureCppBindingsInstalled]) {
    return;
  }
#endif

#if HAS_ANALYTICS_NATIVE
  [self installStartupTimingObserversIfNeeded];
  MargeloAnalyticsNativeObjC* nativeSdk = [MargeloAnalyticsNativeObjC shared];
  RNRuntimeMetricsProvider* metricsProvider = [RNRuntimeMetricsProvider shared];
  NSURL* hostUrl = [NSURL URLWithString:host];
  [nativeSdk setRuntimeMetricsProvider:metricsProvider];
  [nativeSdk startAutomaticLifecycleTracking];
  [nativeSdk setupWithHost:hostUrl
                    apiKey:apiKey
          sampleIntervalMs:sampleIntervalMs
  enableBackgroundSampling:enableBackgroundSampling
             autoInjectTTI:NO
       enableTouchTracking:enableTouchTracking];
  if (autoInjectTTI) {
    [self installAutoTTIObserverIfNeeded];
  }
#endif
}

- (void)installAutoTTIObserverIfNeeded
{
#if HAS_ANALYTICS_NATIVE && HAS_TTI_VIEW
  if (_autoTTIObserver != nil) {
    return;
  }

  __weak MargeloAnalyticsSdk *weakSelf = self;
  _autoTTIObserver = [[NSNotificationCenter defaultCenter]
      addObserverForName:MargeloAnalyticsContentDidAppearNotification
                  object:nil
                   queue:[NSOperationQueue mainQueue]
              usingBlock:^(__unused NSNotification *notification) {
                [weakSelf handleAutoTTIContentDidAppear];
              }];
#endif
}

- (void)handleAutoTTIContentDidAppear
{
#if HAS_ANALYTICS_NATIVE && HAS_TTI_VIEW
  if (_didInjectAutoTTI) {
    return;
  }
  _didInjectAutoTTI = true;

  UIWindow *window = nil;
  for (UIScene *scene in UIApplication.sharedApplication.connectedScenes) {
    if (![scene isKindOfClass:[UIWindowScene class]]) {
      continue;
    }
    for (UIWindow *w in ((UIWindowScene *)scene).windows) {
      if (w.isKeyWindow) {
        window = w;
        break;
      }
    }
    if (window) {
      break;
    }
  }
  if (!window) {
    return;
  }

  MargeloTTIMeasurementViewObjC *ttiView =
      [[MargeloTTIMeasurementViewObjC alloc] initWithFrame:CGRectZero];
  ttiView.isAutoInjected = YES;
  ttiView.ttiSource = @"auto-rn";
  ttiView.onTTIMeasured = ^(__unused double timestampMs, __unused double ttiDurationMs) {
    NSLog(@"[MargeloAnalyticsSdk][WARN] TTI was automatically measured. "
          @"For more accurate results, place TTIMeasurementView manually "
          @"in your view hierarchy. See: https://docs.margelo.com/analytics/tti");
  };
  [window addSubview:ttiView];
#endif
}

- (void)flushNow
{
#if HAS_ANALYTICS_NATIVE
  [[MargeloAnalyticsNativeObjC shared] flushNow];
#endif
}

- (void)readStoredPayloadFilesForDebug:(RCTPromiseResolveBlock)resolve
                                reject:(RCTPromiseRejectBlock)reject
{
  (void)reject;
#if HAS_ANALYTICS_NATIVE
  [[MargeloAnalyticsNativeObjC shared]
      readStoredPayloadFilesForDebugWithCompletion:^(NSDictionary<NSString *, NSArray<NSDictionary<NSString *, NSString *> *> *> *files) {
        resolve(files);
      }];
#else
  resolve(@{
    @"current": @[],
    @"pending": @[]
  });
#endif
}

- (std::shared_ptr<facebook::react::TurboModule>)getTurboModule:
    (const facebook::react::ObjCTurboModule::InitParams &)params
{
  return std::make_shared<facebook::react::NativeMargeloAnalyticsSdkSpecJSI>(params);
}

+ (NSString *)moduleName
{
  return @"MargeloAnalyticsSdk";
}

@end
