#import "MargeloAnalyticsNativeObjC.h"

#include <sys/sysctl.h>
#import <QuartzCore/CABase.h>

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

static double sProcessStartUptimeMs = 0;
static BOOL sIsPrewarmed = NO;

@implementation MargeloAnalyticsNativeObjC

+ (void)load
{
  sIsPrewarmed = [NSProcessInfo.processInfo.environment[@"ActivePrewarm"] isEqualToString:@"1"];

  struct kinfo_proc kinfo;
  size_t size = sizeof(kinfo);
  int mib[4] = { CTL_KERN, KERN_PROC, KERN_PROC_PID, getpid() };
  if (sysctl(mib, 4, &kinfo, &size, NULL, 0) == 0) {
    double processStartWallSec = (double)kinfo.kp_proc.p_starttime.tv_sec
                                + (double)kinfo.kp_proc.p_starttime.tv_usec / 1e6;
    double currentWallSec = [[NSDate date] timeIntervalSince1970];
    double currentUptimeSec = CACurrentMediaTime();
    double processStartUptimeSec = currentUptimeSec - (currentWallSec - processStartWallSec);
    sProcessStartUptimeMs = processStartUptimeSec * 1000.0;
  } else {
    sProcessStartUptimeMs = CACurrentMediaTime() * 1000.0;
  }

  [MargeloAnalyticsNative preRegisterBackgroundTaskIfNeeded];
}

+ (double)processStartUptimeMs
{
  return sProcessStartUptimeMs;
}

+ (BOOL)isPrewarmed
{
  return sIsPrewarmed;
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

- (void)setupWithApiToken:(NSString *)apiToken
         sampleIntervalMs:(double)sampleIntervalMs
 enableBackgroundSampling:(BOOL)enableBackgroundSampling
          autoInjectTTI:(BOOL)autoInjectTTI
    enableTouchTracking:(BOOL)enableTouchTracking
{
  [[MargeloAnalyticsNative shared] setupWithApiToken:apiToken
                                    sampleIntervalMs:sampleIntervalMs
                            enableBackgroundSampling:enableBackgroundSampling
                                     autoInjectTTI:autoInjectTTI
                               enableTouchTracking:enableTouchTracking];
}

- (void)setupWithApiToken:(NSString *)apiToken
         sampleIntervalMs:(double)sampleIntervalMs
 enableBackgroundSampling:(BOOL)enableBackgroundSampling
          autoInjectTTI:(BOOL)autoInjectTTI
{
  [self setupWithApiToken:apiToken
         sampleIntervalMs:sampleIntervalMs
 enableBackgroundSampling:enableBackgroundSampling
          autoInjectTTI:autoInjectTTI
    enableTouchTracking:YES];
}

- (void)setupWithApiToken:(NSString *)apiToken
         sampleIntervalMs:(double)sampleIntervalMs
 enableBackgroundSampling:(BOOL)enableBackgroundSampling
{
  [self setupWithApiToken:apiToken
         sampleIntervalMs:sampleIntervalMs
 enableBackgroundSampling:enableBackgroundSampling
          autoInjectTTI:YES
    enableTouchTracking:YES];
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
