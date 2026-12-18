#import <Foundation/Foundation.h>

@class UIView, PKThreadBenchmark;

NS_ASSUME_NONNULL_BEGIN

@protocol CallstackPerformanceAnalyticsRuntimeMetricsProvider <NSObject>

- (void)getJSHeapInfoAsync:(void (^)(NSDictionary<NSString *, NSNumber *> *heapInfo))callback;
- (NSArray<NSDictionary<NSString *, id> *> *)drainPerformanceEntries;
- (NSDictionary<NSString *, NSNumber *> *)getStartupTiming;
- (NSDictionary<NSString *, id> *)getMetadata;

@end

@interface CallstackPerformanceAnalyticsObjC : NSObject

+ (instancetype)shared;
+ (nullable PKThreadBenchmark *)beginThreadBenchmark:(NSString *)name error:(NSError **)error;
+ (nullable NSDictionary<NSString *, id> *)endThreadBenchmark:(PKThreadBenchmark *)window error:(NSError **)error;

- (void)setupWithHost:(NSURL *)host
                   apiKey:(NSString *)apiKey
         sampleIntervalMs:(double)sampleIntervalMs
 enableBackgroundSampling:(BOOL)enableBackgroundSampling
            autoInjectFCP:(BOOL)autoInjectFCP
      enableTouchTracking:(BOOL)enableTouchTracking;

- (void)setupWithHost:(NSURL *)host
                   apiKey:(NSString *)apiKey
         sampleIntervalMs:(double)sampleIntervalMs
 enableBackgroundSampling:(BOOL)enableBackgroundSampling
            autoInjectFCP:(BOOL)autoInjectFCP;

- (void)setupWithHost:(NSURL *)host
                   apiKey:(NSString *)apiKey
         sampleIntervalMs:(double)sampleIntervalMs
 enableBackgroundSampling:(BOOL)enableBackgroundSampling;

/// Lab mode only: honored when the build has the CALLSTACK_REGRESSION_LAB flag and a lab host was supplied. Call before setup.
- (void)configureLabWithSampleIntervalMs:(NSNumber * _Nullable)sampleIntervalMs metrics:(NSArray<NSString *> * _Nullable)metrics;
/// Lab mode only: open a measurement window (no network I/O until released or maxMs elapses).
- (void)labHoldFlushWithMaxMs:(double)maxMs;
/// Lab mode only: close the window; buffered samples are flushed and the clock is re-synced.
- (void)labReleaseFlush;

/// Lab mode only (no-op otherwise): an app mark/measure (`kind` "mark" | "measure") to stream to the lab host. Times are performance.now() / uptime ms.
- (void)labEventWithName:(NSString *)name kind:(NSString *)kind startMs:(double)startMs durationMs:(double)durationMs;
/// True for a lab build that was given a lab host.
@property(nonatomic, readonly) BOOL labEnabled;

- (void)observeFirstContentfulPaintInView:(UIView *)view source:(NSString *)source;

@property(nonatomic, readonly) NSDictionary<NSString *, id> *startupMarks;

- (void)markFrameScope:(NSString *)screen phase:(NSString *)phase from:(NSString *)from transition:(NSString *)transition;
- (void)finishFrameTransition:(NSString *)transition outcome:(NSString *)outcome;
- (void)flushNow;

- (void)attemptRecordStartupTimingIfNeeded;

- (void)readStoredPayloadFilesForDebugWithCompletion:
    (void (^)(NSDictionary<NSString *, NSArray<NSDictionary<NSString *, NSString *> *> *> *files))
        completion;

- (void)mark:(NSString *)name atMs:(NSNumber * _Nullable)atMs;

- (BOOL)measure:(NSString *)name
      startMark:(NSString *)startMark
        endMark:(NSString * _Nullable)endMark;

- (void)recordEntryWithName:(NSString *)name
                  entryType:(NSString *)entryType
                startTimeMs:(double)startTimeMs
                 durationMs:(double)durationMs
                    metrics:(NSDictionary<NSString *, NSNumber *> *)metrics
                 dimensions:(NSDictionary<NSString *, NSString *> *)dimensions;

- (void)setRuntimeMetricsProvider:(id<CallstackPerformanceAnalyticsRuntimeMetricsProvider> _Nullable)provider;

- (void)startAutomaticLifecycleTracking;

- (void)stopAutomaticLifecycleTracking;

@end

NS_ASSUME_NONNULL_END
