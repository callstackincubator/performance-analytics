#import "MargeloAnalyticsSdk.h"

#if __has_include("MargeloAnalyticsSdk-Swift.h")
#import "MargeloAnalyticsSdk-Swift.h"
#define HAS_ANALYTICS_SWIFT 1
#elif __has_include(<MargeloAnalyticsSdk/MargeloAnalyticsSdk-Swift.h>)
#import <MargeloAnalyticsSdk/MargeloAnalyticsSdk-Swift.h>
#define HAS_ANALYTICS_SWIFT 1
#else
#define HAS_ANALYTICS_SWIFT 0
#endif

@implementation MargeloAnalyticsSdk
- (void)setup:(NSString *)apiToken
sampleIntervalMs:(double)sampleIntervalMs
enableBackgroundSampling:(BOOL)enableBackgroundSampling
{
#if HAS_ANALYTICS_SWIFT
  [[AnalyticsSDK shared] setupWithApiToken:apiToken
                          sampleIntervalMs:sampleIntervalMs
                  enableBackgroundSampling:enableBackgroundSampling];
#endif
}

- (void)flushNow
{
#if HAS_ANALYTICS_SWIFT
  [[AnalyticsSDK shared] flushNow];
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
