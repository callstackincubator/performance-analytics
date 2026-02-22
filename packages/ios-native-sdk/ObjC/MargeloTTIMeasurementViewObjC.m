#import "MargeloTTIMeasurementViewObjC.h"

#if __has_include("MargeloAnalyticsNative-Swift.h")
#import "MargeloAnalyticsNative-Swift.h"
#elif __has_include(<MargeloAnalyticsNative/MargeloAnalyticsNative-Swift.h>)
#import <MargeloAnalyticsNative/MargeloAnalyticsNative-Swift.h>
#else
#error "MargeloAnalyticsNative-Swift.h not found"
#endif

@implementation MargeloTTIMeasurementViewObjC {
  TTIMeasurementView *_swiftView;
}

- (instancetype)initWithFrame:(CGRect)frame {
  if (self = [super initWithFrame:frame]) {
    _swiftView = [[TTIMeasurementView alloc] initWithFrame:frame];
    __weak typeof(self) weakSelf = self;
    _swiftView.onMeasured = ^(double timestampMs, double ttiDurationMs) {
      MargeloTTIMeasurementViewObjC *strongSelf = weakSelf;
      if (strongSelf && strongSelf.onTTIMeasured) {
        strongSelf.onTTIMeasured(timestampMs, ttiDurationMs);
      }
    };
    [self addSubview:_swiftView];
  }
  return self;
}

- (void)layoutSubviews {
  [super layoutSubviews];
  _swiftView.frame = self.bounds;
}

- (void)setIsAutoInjected:(BOOL)isAutoInjected {
  _swiftView.isAutoInjected = isAutoInjected;
}

- (BOOL)isAutoInjected {
  return _swiftView.isAutoInjected;
}

- (void)setTtiSource:(NSString *)ttiSource {
  _swiftView.ttiSource = ttiSource;
}

- (NSString *)ttiSource {
  return _swiftView.ttiSource;
}

@end
