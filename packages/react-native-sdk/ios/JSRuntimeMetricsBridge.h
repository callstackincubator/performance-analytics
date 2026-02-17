#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

typedef void (^JSRuntimeMetricsBridgeHeapInfoCallback)(NSDictionary<NSString *, NSNumber *> *heapInfo);

@interface JSRuntimeMetricsBridge : NSObject

+ (void)getJSHeapInfoAsync:(JSRuntimeMetricsBridgeHeapInfoCallback _Nullable)callback;
+ (NSArray<NSDictionary<NSString *, id> *> *)drainPerformanceEntries;
+ (NSDictionary<NSString *, NSNumber *> *)getStartupTiming;

@end

NS_ASSUME_NONNULL_END
