#import "include/CallstackPerformanceAnalytics/CallstackPerformanceAnalyticsObjC.h"

#if SWIFT_PACKAGE
@import CallstackPerformanceAnalytics;
#elif __has_include("CallstackPerformanceAnalytics-Swift.h")
#import "CallstackPerformanceAnalytics-Swift.h"
#elif __has_include(<CallstackPerformanceAnalytics/CallstackPerformanceAnalytics-Swift.h>)
#import <CallstackPerformanceAnalytics/CallstackPerformanceAnalytics-Swift.h>
#else
#error "CallstackPerformanceAnalytics-Swift.h not found"
#endif

@interface MargeloAnalyticsRuntimeMetricsProviderAdapter : NSObject <MargeloAnalyticsRuntimeMetricsProvider>

@property(nonatomic, strong) id<CallstackPerformanceAnalyticsRuntimeMetricsProvider> provider;

- (instancetype)initWithProvider:(id<CallstackPerformanceAnalyticsRuntimeMetricsProvider>)provider;

@end

@implementation MargeloAnalyticsRuntimeMetricsProviderAdapter

- (instancetype)initWithProvider:(id<CallstackPerformanceAnalyticsRuntimeMetricsProvider>)provider
{
  self = [super init];
  if (self != nil) {
    _provider = provider;
  }
  return self;
}

- (void)getJSHeapInfoAsync:(void (^)(NSDictionary<NSString *, NSNumber *> *))callback
{
  [self.provider getJSHeapInfoAsync:callback];
}

- (NSArray<NSDictionary<NSString *, id> *> *)drainPerformanceEntries
{
  return [self.provider drainPerformanceEntries];
}

- (NSDictionary<NSString *, NSNumber *> *)getStartupTiming
{
  return [self.provider getStartupTiming];
}

- (NSDictionary<NSString *, id> *)getMetadata
{
  return [self.provider getMetadata];
}

@end

@interface CallstackPerformanceAnalyticsObjC ()

@property(nonatomic, strong, nullable)
    MargeloAnalyticsRuntimeMetricsProviderAdapter *runtimeProviderAdapter;

@end

@implementation CallstackPerformanceAnalyticsObjC

+ (PKThreadBenchmark *)beginThreadBenchmark:(NSString *)name error:(NSError **)error
{
  return [[PKThreadBenchmark alloc] initWithName:name error:error];
}

+ (NSDictionary<NSString *, id> *)endThreadBenchmark:(PKThreadBenchmark *)window error:(NSError **)error
{
  PKThreadBenchmarkResult *result = [window endWithError:error];
  if (result == nil) return nil;
  return @{
    @"name": result.name, @"threadId": @(result.threadId),
    @"elapsedMs": @(result.elapsedMs), @"threadCpuMs": @(result.threadCpuMs),
    @"countersAvailable": @(result.countersAvailable), @"counterErrno": @(result.counterErrno)
  };
}

+ (void)load
{
  [CallstackPerformanceAnalytics preRegisterBackgroundTaskIfNeeded];
}

+ (instancetype)shared
{
  static CallstackPerformanceAnalyticsObjC *sharedInstance = nil;
  static dispatch_once_t onceToken;
  dispatch_once(&onceToken, ^{
    sharedInstance = [[CallstackPerformanceAnalyticsObjC alloc] init];
  });
  return sharedInstance;
}

- (void)setupWithHost:(NSURL *)host
                   apiKey:(NSString *)apiKey
         sampleIntervalMs:(double)sampleIntervalMs
 enableBackgroundSampling:(BOOL)enableBackgroundSampling
            autoInjectFCP:(BOOL)autoInjectFCP
      enableTouchTracking:(BOOL)enableTouchTracking
{
  CallstackPerformanceAnalytics* nativeSdk = [CallstackPerformanceAnalytics shared];
  [nativeSdk setupWithHost:host
                    apiKey:apiKey
          sampleIntervalMs:sampleIntervalMs
  enableBackgroundSampling:enableBackgroundSampling
             autoInjectFCP:autoInjectFCP
       enableTouchTracking:enableTouchTracking];
}

- (void)setupWithHost:(NSURL *)host
                   apiKey:(NSString *)apiKey
         sampleIntervalMs:(double)sampleIntervalMs
 enableBackgroundSampling:(BOOL)enableBackgroundSampling
            autoInjectFCP:(BOOL)autoInjectFCP
{
  [self setupWithHost:host
                   apiKey:apiKey
         sampleIntervalMs:sampleIntervalMs
 enableBackgroundSampling:enableBackgroundSampling
            autoInjectFCP:autoInjectFCP
      enableTouchTracking:YES];
}

- (void)setupWithHost:(NSURL *)host
                   apiKey:(NSString *)apiKey
         sampleIntervalMs:(double)sampleIntervalMs
 enableBackgroundSampling:(BOOL)enableBackgroundSampling
{
  [self setupWithHost:host
                   apiKey:apiKey
         sampleIntervalMs:sampleIntervalMs
 enableBackgroundSampling:enableBackgroundSampling
            autoInjectFCP:YES
      enableTouchTracking:YES];
}

- (void)configureLabWithSampleIntervalMs:(NSNumber *)sampleIntervalMs metrics:(NSArray<NSString *> *)metrics
{
  [[CallstackPerformanceAnalytics shared] configureLabWithSampleIntervalMs:sampleIntervalMs metrics:metrics];
}

- (void)labHoldFlushWithMaxMs:(double)maxMs
{
  [[CallstackPerformanceAnalytics shared] labHoldFlushWithMaxMs:maxMs];
}

- (void)labReleaseFlush
{
  [[CallstackPerformanceAnalytics shared] labReleaseFlush];
}

- (void)labEventWithName:(NSString *)name kind:(NSString *)kind startMs:(double)startMs durationMs:(double)durationMs
{
  [[CallstackPerformanceAnalytics shared] labEventWithName:name kind:kind startMs:startMs durationMs:durationMs];
}

- (BOOL)labEnabled
{
  return [CallstackPerformanceAnalytics shared].labEnabled;
}

- (void)observeFirstContentfulPaintInView:(UIView *)view source:(NSString *)source
{
  [[CallstackPerformanceAnalytics shared] observeFirstContentfulPaintInView:view source:source];
}

- (NSDictionary<NSString *, id> *)startupMarks
{
  return [CallstackPerformanceAnalytics shared].startupMarks;
}

- (void)markFrameScope:(NSString *)screen phase:(NSString *)phase from:(NSString *)from transition:(NSString *)transition
{
  [[CallstackPerformanceAnalytics shared] markFrameScope:screen phase:phase from:from transition:transition];
}

- (void)finishFrameTransition:(NSString *)transition outcome:(NSString *)outcome
{
  [[CallstackPerformanceAnalytics shared] finishFrameTransition:transition outcome:outcome];
}

- (void)flushNow
{
  [[CallstackPerformanceAnalytics shared] flushNow];
}

- (void)attemptRecordStartupTimingIfNeeded
{
  [[CallstackPerformanceAnalytics shared] attemptRecordStartupTimingIfNeeded];
}

- (void)readStoredPayloadFilesForDebugWithCompletion:
    (void (^)(NSDictionary<NSString *, NSArray<NSDictionary<NSString *, NSString *> *> *> *))completion
{
  [[CallstackPerformanceAnalytics shared] readStoredPayloadFilesForDebugWithCompletion:completion];
}

- (void)mark:(NSString *)name atMs:(NSNumber * _Nullable)atMs
{
  [[CallstackPerformanceAnalytics shared] mark:name atMs:atMs];
}

- (BOOL)measure:(NSString *)name
      startMark:(NSString *)startMark
        endMark:(NSString * _Nullable)endMark
{
  return [[CallstackPerformanceAnalytics shared] measure:name startMark:startMark endMark:endMark];
}

- (void)recordEntryWithName:(NSString *)name
                  entryType:(NSString *)entryType
                startTimeMs:(double)startTimeMs
                 durationMs:(double)durationMs
                    metrics:(NSDictionary<NSString *, NSNumber *> *)metrics
                 dimensions:(NSDictionary<NSString *, NSString *> *)dimensions
{
  [[CallstackPerformanceAnalytics shared] recordEntryWithName:name
                                             entryType:entryType
                                           startTimeMs:startTimeMs
                                            durationMs:durationMs
                                               metrics:metrics
                                            dimensions:dimensions];
}

- (void)setRuntimeMetricsProvider:(id<CallstackPerformanceAnalyticsRuntimeMetricsProvider> _Nullable)provider
{
  if (provider == nil) {
    self.runtimeProviderAdapter = nil;
    [[CallstackPerformanceAnalytics shared] setRuntimeMetricsProvider:nil];
    return;
  }

  self.runtimeProviderAdapter =
      [[MargeloAnalyticsRuntimeMetricsProviderAdapter alloc] initWithProvider:provider];
  [[CallstackPerformanceAnalytics shared] setRuntimeMetricsProvider:self.runtimeProviderAdapter];
}

- (void)startAutomaticLifecycleTracking
{
  [[CallstackPerformanceAnalytics shared] startAutomaticLifecycleTracking];
}

- (void)stopAutomaticLifecycleTracking
{
  [[CallstackPerformanceAnalytics shared] stopAutomaticLifecycleTracking];
}

@end
