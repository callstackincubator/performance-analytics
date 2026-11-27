#import "include/CallstackPerformanceAnalytics/MargeloMeasurementViewObjC.h"

#if SWIFT_PACKAGE
@import CallstackPerformanceAnalytics;
#elif __has_include("CallstackPerformanceAnalytics-Swift.h")
#import "CallstackPerformanceAnalytics-Swift.h"
#elif __has_include(<CallstackPerformanceAnalytics/CallstackPerformanceAnalytics-Swift.h>)
#import <CallstackPerformanceAnalytics/CallstackPerformanceAnalytics-Swift.h>
#else
#error "CallstackPerformanceAnalytics-Swift.h not found"
#endif

@implementation MargeloMeasurementViewObjC {
  MeasurementView *_swiftView;
}

- (instancetype)initWithFrame:(CGRect)frame {
  if (self = [super initWithFrame:frame]) {
    _swiftView = [[MeasurementView alloc] initWithFrame:frame];
    [self addSubview:_swiftView];
  }
  return self;
}

- (void)layoutSubviews {
  [super layoutSubviews];
  _swiftView.frame = self.bounds;
}

- (void)setOnFirstDrawnFinished:(MargeloFirstDrawnFinishedBlock)callback {
  _swiftView.onFirstDrawnFinished = callback;
}

- (MargeloFirstDrawnFinishedBlock)onFirstDrawnFinished {
  return _swiftView.onFirstDrawnFinished;
}

@end
