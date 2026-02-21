#import "RCTTTIMeasurementView.h"

#import <react/renderer/components/MargeloAnalyticsSdkSpec/ComponentDescriptors.h>
#import <react/renderer/components/MargeloAnalyticsSdkSpec/EventEmitters.h>
#import <react/renderer/components/MargeloAnalyticsSdkSpec/Props.h>
#import <react/renderer/components/MargeloAnalyticsSdkSpec/RCTComponentViewHelpers.h>

#if __has_include(<MargeloAnalyticsNative/MargeloTTIMeasurementViewObjC.h>)
#import <MargeloAnalyticsNative/MargeloTTIMeasurementViewObjC.h>
#define HAS_TTI_VIEW 1
#else
#define HAS_TTI_VIEW 0
#endif

using namespace facebook::react;

@interface RCTTTIMeasurementView () <RCTTTIMeasurementViewViewProtocol>
@end

@implementation RCTTTIMeasurementView {
#if HAS_TTI_VIEW
  MargeloTTIMeasurementViewObjC *_nativeView;
#endif
}

- (instancetype)init {
  if (self = [super init]) {
#if HAS_TTI_VIEW
    _nativeView = [[MargeloTTIMeasurementViewObjC alloc] init];
    __weak __typeof(self) weakSelf = self;
    _nativeView.onTTIMeasured = ^(double timestampMs, double ttiDurationMs) {
      __strong __typeof(self) strongSelf = weakSelf;
      if (strongSelf) {
        [strongSelf emitTTIMeasuredWithTimestampMs:timestampMs ttiDurationMs:ttiDurationMs];
      }
    };
    [self addSubview:_nativeView];
#endif
  }
  return self;
}

- (void)layoutSubviews {
  [super layoutSubviews];
#if HAS_TTI_VIEW
  _nativeView.frame = self.bounds;
#endif
}

- (void)emitTTIMeasuredWithTimestampMs:(double)timestampMs ttiDurationMs:(double)ttiDurationMs {
  if (_eventEmitter) {
    TTIMeasurementViewEventEmitter::OnTTIMeasured event = {
      .timestampMs = timestampMs,
      .ttiDurationMs = ttiDurationMs,
    };
    static_cast<const TTIMeasurementViewEventEmitter &>(*_eventEmitter).onTTIMeasured(event);
  }
}

+ (ComponentDescriptorProvider)componentDescriptorProvider {
  return concreteComponentDescriptorProvider<TTIMeasurementViewComponentDescriptor>();
}

@end

Class<RCTComponentViewProtocol> RCTTTIMeasurementViewCls(void) {
  return RCTTTIMeasurementView.class;
}
