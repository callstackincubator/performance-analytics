#import "JSRuntimeMetricsBridge.h"

FOUNDATION_EXPORT void MargeloAnalyticsGetJSHeapInfoAsync(
    JSRuntimeMetricsBridgeHeapInfoCallback _Nullable callback);
FOUNDATION_EXPORT NSArray<NSDictionary<NSString *, id> *> *MargeloAnalyticsDrainPerformanceEntries(void);
FOUNDATION_EXPORT NSDictionary<NSString *, NSNumber *> *MargeloAnalyticsGetStartupTiming(void);

@implementation JSRuntimeMetricsBridge

+ (void)getJSHeapInfoAsync:(JSRuntimeMetricsBridgeHeapInfoCallback)callback
{
  if (callback == nil) {
    return;
  }
  MargeloAnalyticsGetJSHeapInfoAsync(callback);
}

+ (NSArray<NSDictionary<NSString *, id> *> *)drainPerformanceEntries
{
  return MargeloAnalyticsDrainPerformanceEntries();
}

+ (NSDictionary<NSString *, NSNumber *> *)getStartupTiming
{
  return MargeloAnalyticsGetStartupTiming();
}

@end
