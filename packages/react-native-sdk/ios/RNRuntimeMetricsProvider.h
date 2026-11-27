#import <Foundation/Foundation.h>
#import <CallstackPerformanceAnalytics/CallstackPerformanceAnalyticsObjC.h>

NS_ASSUME_NONNULL_BEGIN

@interface RNRuntimeMetricsProvider : NSObject <CallstackPerformanceAnalyticsRuntimeMetricsProvider>

+ (instancetype)shared;

@end

NS_ASSUME_NONNULL_END
