#import <MargeloAnalyticsSdkSpec/MargeloAnalyticsSdkSpec.h>

typedef void (^MargeloAnalyticsHeapInfoCallback)(NSDictionary<NSString *, NSNumber *> *heapInfo);

FOUNDATION_EXPORT NSDictionary<NSString *, NSNumber *> *MargeloAnalyticsGetJSHeapInfo(void);
FOUNDATION_EXPORT void MargeloAnalyticsGetJSHeapInfoAsync(
    MargeloAnalyticsHeapInfoCallback _Nullable callback);

@interface MargeloAnalyticsSdk : NSObject <NativeMargeloAnalyticsSdkSpec>

@end
