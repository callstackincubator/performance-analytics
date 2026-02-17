#import <MargeloAnalyticsSdkSpec/MargeloAnalyticsSdkSpec.h>

typedef void (^MargeloAnalyticsHeapInfoCallback)(NSDictionary<NSString *, NSNumber *> *heapInfo);

FOUNDATION_EXPORT NSDictionary<NSString *, NSNumber *> *MargeloAnalyticsGetJSHeapInfo(void);
FOUNDATION_EXPORT void MargeloAnalyticsGetJSHeapInfoAsync(
    MargeloAnalyticsHeapInfoCallback _Nullable callback);
FOUNDATION_EXPORT NSArray<NSDictionary<NSString *, id> *> *MargeloAnalyticsDrainPerformanceEntries(void);
FOUNDATION_EXPORT NSDictionary<NSString *, NSNumber *> *MargeloAnalyticsGetStartupTiming(void);

@interface MargeloAnalyticsSdk : NSObject <NativeMargeloAnalyticsSdkSpec>

@end
