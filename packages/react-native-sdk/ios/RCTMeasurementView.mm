#import "RCTMeasurementView.h"
#import <QuartzCore/QuartzCore.h>

#import <react/renderer/components/MargeloAnalyticsSdkSpec/ComponentDescriptors.h>
#import <react/renderer/components/MargeloAnalyticsSdkSpec/EventEmitters.h>
#import <react/renderer/components/MargeloAnalyticsSdkSpec/Props.h>
#import <react/renderer/components/MargeloAnalyticsSdkSpec/RCTComponentViewHelpers.h>

#import <CallstackPerformanceAnalytics/MargeloMeasurementViewObjC.h>

using namespace facebook::react;

@interface RCTMeasurementView () <RCTMeasurementViewViewProtocol>
@end

@implementation RCTMeasurementView

- (instancetype)initWithFrame:(CGRect)frame {
  if (self = [super initWithFrame:frame]) {
    _props = MeasurementViewShadowNode::defaultSharedProps();
    MargeloMeasurementViewObjC *nativeView = [[MargeloMeasurementViewObjC alloc] initWithFrame:frame];
    __weak RCTMeasurementView *weakSelf = self;
    nativeView.onFirstDrawnFinished = ^(double timestampMs) {
      [weakSelf emitFirstDrawnFinished:timestampMs];
    };
    self.contentView = nativeView;
  }
  return self;
}

- (void)emitFirstDrawnFinished:(double)timestampMs {
  if (_eventEmitter) {
    const double uptimeMs = CACurrentMediaTime() * 1000;
    MeasurementViewEventEmitter::OnFirstDrawnFinished event = {
      .timestampMs = timestampMs,
      .uptimeMs = uptimeMs,
    };
    static_cast<const MeasurementViewEventEmitter &>(*_eventEmitter).onFirstDrawnFinished(event);
  }
}

// Each React mount owns its first-draw observation.
+ (BOOL)shouldBeRecycled {
  return NO;
}

+ (ComponentDescriptorProvider)componentDescriptorProvider {
  return concreteComponentDescriptorProvider<MeasurementViewComponentDescriptor>();
}

@end

Class<RCTComponentViewProtocol> RCTMeasurementViewCls(void) {
  return RCTMeasurementView.class;
}
