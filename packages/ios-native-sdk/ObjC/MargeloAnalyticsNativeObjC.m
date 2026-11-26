#import "MargeloAnalyticsNativeObjC.h"

#if __has_include("MargeloAnalyticsNative-Swift.h")
#import "MargeloAnalyticsNative-Swift.h"
#elif __has_include(<MargeloAnalyticsNative/MargeloAnalyticsNative-Swift.h>)
#import <MargeloAnalyticsNative/MargeloAnalyticsNative-Swift.h>
#else
#error "MargeloAnalyticsNative-Swift.h not found"
#endif

@interface MargeloAnalyticsRuntimeMetricsProviderAdapter : NSObject <MargeloAnalyticsRuntimeMetricsProvider>

@property(nonatomic, strong) id<MargeloAnalyticsNativeRuntimeMetricsProvider> provider;

- (instancetype)initWithProvider:(id<MargeloAnalyticsNativeRuntimeMetricsProvider>)provider;

@end

@implementation MargeloAnalyticsRuntimeMetricsProviderAdapter

- (instancetype)initWithProvider:(id<MargeloAnalyticsNativeRuntimeMetricsProvider>)provider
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

@interface MargeloAnalyticsNativeObjC ()

@property(nonatomic, strong, nullable)
    MargeloAnalyticsRuntimeMetricsProviderAdapter *runtimeProviderAdapter;

@end

@implementation MargeloAnalyticsNativeObjC

+ (void)load
{
  [MargeloAnalyticsNative preRegisterBackgroundTaskIfNeeded];
}

+ (instancetype)shared
{
  static MargeloAnalyticsNativeObjC *sharedInstance = nil;
  static dispatch_once_t onceToken;
  dispatch_once(&onceToken, ^{
    sharedInstance = [[MargeloAnalyticsNativeObjC alloc] init];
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
  MargeloAnalyticsNative* nativeSdk = [MargeloAnalyticsNative shared];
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
  [[MargeloAnalyticsNative shared] configureLabWithSampleIntervalMs:sampleIntervalMs metrics:metrics];
}

- (void)labHoldFlushWithMaxMs:(double)maxMs
{
  [[MargeloAnalyticsNative shared] labHoldFlushWithMaxMs:maxMs];
}

- (void)labReleaseFlush
{
  [[MargeloAnalyticsNative shared] labReleaseFlush];
}

- (void)labEventWithName:(NSString *)name kind:(NSString *)kind startMs:(double)startMs durationMs:(double)durationMs
{
  [[MargeloAnalyticsNative shared] labEventWithName:name kind:kind startMs:startMs durationMs:durationMs];
}

- (BOOL)labEnabled
{
  return [MargeloAnalyticsNative shared].labEnabled;
}

- (void)observeFirstContentfulPaintInView:(UIView *)view source:(NSString *)source
{
  [[MargeloAnalyticsNative shared] observeFirstContentfulPaintInView:view source:source];
}

- (NSDictionary<NSString *, id> *)startupMarks
{
  return [MargeloAnalyticsNative shared].startupMarks;
}

- (void)markFrameScope:(NSString *)screen phase:(NSString *)phase from:(NSString *)from transition:(NSString *)transition
{
  [[MargeloAnalyticsNative shared] markFrameScope:screen phase:phase from:from transition:transition];
}

- (void)finishFrameTransition:(NSString *)transition outcome:(NSString *)outcome
{
  [[MargeloAnalyticsNative shared] finishFrameTransition:transition outcome:outcome];
}

- (void)flushNow
{
  [[MargeloAnalyticsNative shared] flushNow];
}

- (void)attemptRecordStartupTimingIfNeeded
{
  [[MargeloAnalyticsNative shared] attemptRecordStartupTimingIfNeeded];
}

- (void)readStoredPayloadFilesForDebugWithCompletion:
    (void (^)(NSDictionary<NSString *, NSArray<NSDictionary<NSString *, NSString *> *> *> *))completion
{
  [[MargeloAnalyticsNative shared] readStoredPayloadFilesForDebugWithCompletion:completion];
}

- (void)mark:(NSString *)name atMs:(NSNumber * _Nullable)atMs
{
  [[MargeloAnalyticsNative shared] mark:name atMs:atMs];
}

- (BOOL)measure:(NSString *)name
      startMark:(NSString *)startMark
        endMark:(NSString * _Nullable)endMark
{
  return [[MargeloAnalyticsNative shared] measure:name startMark:startMark endMark:endMark];
}

- (void)recordEntryWithName:(NSString *)name
                  entryType:(NSString *)entryType
                startTimeMs:(double)startTimeMs
                 durationMs:(double)durationMs
                    metrics:(NSDictionary<NSString *, NSNumber *> *)metrics
                 dimensions:(NSDictionary<NSString *, NSString *> *)dimensions
{
  [[MargeloAnalyticsNative shared] recordEntryWithName:name
                                             entryType:entryType
                                           startTimeMs:startTimeMs
                                            durationMs:durationMs
                                               metrics:metrics
                                            dimensions:dimensions];
}

- (void)setRuntimeMetricsProvider:(id<MargeloAnalyticsNativeRuntimeMetricsProvider> _Nullable)provider
{
  if (provider == nil) {
    self.runtimeProviderAdapter = nil;
    [[MargeloAnalyticsNative shared] setRuntimeMetricsProvider:nil];
    return;
  }

  self.runtimeProviderAdapter =
      [[MargeloAnalyticsRuntimeMetricsProviderAdapter alloc] initWithProvider:provider];
  [[MargeloAnalyticsNative shared] setRuntimeMetricsProvider:self.runtimeProviderAdapter];
}

- (void)startAutomaticLifecycleTracking
{
  [[MargeloAnalyticsNative shared] startAutomaticLifecycleTracking];
}

- (void)stopAutomaticLifecycleTracking
{
  [[MargeloAnalyticsNative shared] stopAutomaticLifecycleTracking];
}

@end
