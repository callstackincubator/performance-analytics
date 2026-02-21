#import <UIKit/UIKit.h>

NS_ASSUME_NONNULL_BEGIN

typedef void (^MargeloOnTTIMeasuredBlock)(double timestampMs, double ttiDurationMs);

@interface MargeloTTIMeasurementViewObjC : UIView
@property (nonatomic, copy, nullable) MargeloOnTTIMeasuredBlock onTTIMeasured;
@end

NS_ASSUME_NONNULL_END
