#import <Foundation/Foundation.h>
#import <MargeloAnalyticsNative/MargeloAnalyticsNativeObjC.h>

NS_ASSUME_NONNULL_BEGIN

@interface RNRuntimeMetricsProvider : NSObject <MargeloAnalyticsNativeRuntimeMetricsProvider>

+ (instancetype)shared;

@end

NS_ASSUME_NONNULL_END
