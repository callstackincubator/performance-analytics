#import "MargeloAnalyticsSdk.h"

#include <exception>

#if __has_include(<CallstackPerformanceAnalytics/CallstackPerformanceAnalyticsObjC.h>)
#import <CallstackPerformanceAnalytics/CallstackPerformanceAnalyticsObjC.h>
#import "RNRuntimeMetricsProvider.h"
#define HAS_ANALYTICS_NATIVE 1
#else
#define HAS_ANALYTICS_NATIVE 0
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
  bool _didInstallStartupTimingObservers;
  bool _autoInjectFCP;
  NSMutableDictionary<NSNumber *, PKThreadBenchmark *> *_benchmarkWindows;
  uint64_t _nextBenchmarkHandle;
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
    const bool collectEntries = ![[self isLabEnabled] boolValue];
    margelo::analytics::install(*_runtime, callInvoker, collectEntries);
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
}
#endif

- (void)dealloc
{
  [self removeStartupTimingObservers];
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
                                       queue:NSOperationQueue.mainQueue
                                  usingBlock:^(NSNotification *notification) {
                                    MargeloAnalyticsSdk *module = weakSelf;
                                    [module handleReactNativeStartupSignal];
                                    if (module && module->_autoInjectFCP) {
                                      UIView *root = notification.object;
                                      [[CallstackPerformanceAnalyticsObjC shared] observeFirstContentfulPaintInView:root
                                                                                                     source:@"auto-rn"];
                                    }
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
  [[CallstackPerformanceAnalyticsObjC shared] attemptRecordStartupTimingIfNeeded];
#endif
}

- (void)setup:(NSString *)host
apiKey:(NSString *)apiKey
sampleIntervalMs:(double)sampleIntervalMs
enableBackgroundSampling:(BOOL)enableBackgroundSampling
autoInjectFCP:(BOOL)autoInjectFCP
enableTouchTracking:(BOOL)enableTouchTracking
{
#ifdef RCT_NEW_ARCH_ENABLED
  if (![self ensureCppBindingsInstalled]) {
    return;
  }
#endif

#if HAS_ANALYTICS_NATIVE
  dispatch_block_t configureObserver = ^{
    self->_autoInjectFCP = autoInjectFCP;
    [self installStartupTimingObserversIfNeeded];
  };
  if (NSThread.isMainThread) {
    configureObserver();
  } else {
    dispatch_async(dispatch_get_main_queue(), configureObserver);
  }
  CallstackPerformanceAnalyticsObjC* nativeSdk = [CallstackPerformanceAnalyticsObjC shared];
  RNRuntimeMetricsProvider* metricsProvider = [RNRuntimeMetricsProvider shared];
  NSURL* hostUrl = [NSURL URLWithString:host];
  [nativeSdk setRuntimeMetricsProvider:metricsProvider];
  [nativeSdk startAutomaticLifecycleTracking];
  [nativeSdk setupWithHost:hostUrl
                    apiKey:apiKey
          sampleIntervalMs:sampleIntervalMs
  enableBackgroundSampling:enableBackgroundSampling
             autoInjectFCP:NO
       enableTouchTracking:enableTouchTracking];
#endif
}

- (void)recordMetric:(NSString *)name
         timestampMs:(double)timestampMs
             metrics:(NSDictionary *)metrics
          dimensions:(NSDictionary *)dimensions
{
#if HAS_ANALYTICS_NATIVE
  CallstackPerformanceAnalyticsObjC *sdk = [CallstackPerformanceAnalyticsObjC shared];
  [sdk recordEntryWithName:name
                 entryType:@"metric"
               startTimeMs:timestampMs
                durationMs:0
                   metrics:metrics
                dimensions:dimensions];
#endif
}

- (NSNumber *)beginThreadBenchmark:(NSString *)name
{
  @synchronized (self) {
    NSError *error = nil;
    PKThreadBenchmark *window = [CallstackPerformanceAnalyticsObjC beginThreadBenchmark:name error:&error];
    if (window == nil) [NSException raise:NSInvalidArgumentException format:@"%@", error.localizedDescription];
    if (_benchmarkWindows == nil) _benchmarkWindows = [NSMutableDictionary new];
    NSNumber *handle = @(++_nextBenchmarkHandle);
    _benchmarkWindows[handle] = window;
    return handle;
  }
}

- (NSDictionary *)endThreadBenchmark:(double)handle
{
  @synchronized (self) {
    NSNumber *key = @(handle);
    PKThreadBenchmark *window = _benchmarkWindows[key];
    if (window == nil) [NSException raise:NSInvalidArgumentException format:@"Unknown benchmark window."];
    NSError *error = nil;
    NSDictionary *result = [CallstackPerformanceAnalyticsObjC endThreadBenchmark:window error:&error];
    if (result == nil) [NSException raise:NSInvalidArgumentException format:@"%@", error.localizedDescription];
    [_benchmarkWindows removeObjectForKey:key];
    return result;
  }
}

- (NSDictionary *)getStartupMarks
{
#if HAS_ANALYTICS_NATIVE
  return [CallstackPerformanceAnalyticsObjC shared].startupMarks;
#else
  return @{};
#endif
}

- (void)markFrameScope:(NSString *)screen phase:(NSString *)phase from:(NSString *)from transition:(NSString *)transition
{
#if HAS_ANALYTICS_NATIVE
  [[CallstackPerformanceAnalyticsObjC shared] markFrameScope:screen phase:phase from:from transition:transition];
#endif
}

- (void)finishFrameTransition:(NSString *)transition outcome:(NSString *)outcome
{
#if HAS_ANALYTICS_NATIVE
  [[CallstackPerformanceAnalyticsObjC shared] finishFrameTransition:transition outcome:outcome];
#endif
}

- (void)configureLab:(NSNumber *)sampleIntervalMs
{
#if HAS_ANALYTICS_NATIVE
  [[CallstackPerformanceAnalyticsObjC shared] configureLabWithSampleIntervalMs:sampleIntervalMs];
#endif
}

- (void)labEvent:(NSString *)name kind:(NSString *)kind startMs:(double)startMs durationMs:(double)durationMs
{
#if HAS_ANALYTICS_NATIVE
  [[CallstackPerformanceAnalyticsObjC shared] labEventWithName:name kind:kind startMs:startMs durationMs:durationMs];
#endif
}

- (NSNumber *)isLabEnabled
{
#if HAS_ANALYTICS_NATIVE
  return @([CallstackPerformanceAnalyticsObjC shared].labEnabled);
#else
  return @NO;
#endif
}

- (void)withdrawConsent
{
#ifdef RCT_NEW_ARCH_ENABLED
  margelo::analytics::stopCollectingEntries();
  _didInstallCppBindings = false;
#endif
#if HAS_ANALYTICS_NATIVE
  dispatch_async(dispatch_get_main_queue(), ^{
    self->_autoInjectFCP = NO;
    [self removeStartupTimingObservers];
    self->_didInstallStartupTimingObservers = NO;
  });
  [[CallstackPerformanceAnalyticsObjC shared] withdrawConsent];
#endif
}

- (void)flushNow
{
#if HAS_ANALYTICS_NATIVE
  [[CallstackPerformanceAnalyticsObjC shared] flushNow];
#endif
}

- (void)readStoredPayloadFilesForDebug:(RCTPromiseResolveBlock)resolve
                                reject:(RCTPromiseRejectBlock)reject
{
  (void)reject;
#if HAS_ANALYTICS_NATIVE
  [[CallstackPerformanceAnalyticsObjC shared]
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
