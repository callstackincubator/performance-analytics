#import "RNRuntimeMetricsProvider.h"
#import "JSRuntimeMetricsBridge.h"
#import <React/RCTVersion.h>

static NSString *MargeloAnalyticsReactNativeVersionString(void) {
  NSDictionary *version = RCTGetReactNativeVersion();
  NSNumber *major = version[RCTVersionMajor];
  NSNumber *minor = version[RCTVersionMinor];
  NSNumber *patch = version[RCTVersionPatch];
  id prereleaseValue = version[RCTVersionPrerelease];

  if (major == nil || minor == nil || patch == nil) {
    return @"unknown";
  }

  NSString *baseVersion =
      [NSString stringWithFormat:@"%@.%@.%@", major, minor, patch];
  if (prereleaseValue == nil || prereleaseValue == [NSNull null]) {
    return baseVersion;
  }

  NSString *prerelease = [prereleaseValue description];
  if (prerelease.length == 0) {
    return baseVersion;
  }

  return [baseVersion stringByAppendingFormat:@"-%@", prerelease];
}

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

- (NSDictionary<NSString *, id> *)getMetadata
{
  return @{
    @"reactNativeVersion": MargeloAnalyticsReactNativeVersionString(),
  };
}

@end
