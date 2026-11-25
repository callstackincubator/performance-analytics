#import "MargeloMeasurementViewObjC.h"

#if __has_include("MargeloAnalyticsNative-Swift.h")
#import "MargeloAnalyticsNative-Swift.h"
#elif __has_include(<MargeloAnalyticsNative/MargeloAnalyticsNative-Swift.h>)
#import <MargeloAnalyticsNative/MargeloAnalyticsNative-Swift.h>
#else
#error "MargeloAnalyticsNative-Swift.h not found"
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
