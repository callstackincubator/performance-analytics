#import "RNRuntimeMetricsProvider.h"
#import "JSRuntimeMetricsBridge.h"

@implementation RNRuntimeMetricsProvider

+ (instancetype)shared
{
  static RNRuntimeMetricsProvider *sharedInstance = nil;
  static dispatch_once_t onceToken;
  dispatch_once(&onceToken, ^{
    sharedInstance = [[RNRuntimeMetricsProvider alloc] init];
  });
  return sharedInstance;
}

- (void)getJSHeapInfoAsync:(void (^)(NSDictionary<NSString *, NSNumber *> *))callback
{
  [JSRuntimeMetricsBridge getJSHeapInfoAsync:callback];
}

- (NSArray<NSDictionary<NSString *, id> *> *)drainPerformanceEntries
{
  return [JSRuntimeMetricsBridge drainPerformanceEntries];
}

- (NSDictionary<NSString *, NSNumber *> *)getStartupTiming
{
  return [JSRuntimeMetricsBridge getStartupTiming];
}

@end
