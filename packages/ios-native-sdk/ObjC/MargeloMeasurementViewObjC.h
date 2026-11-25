#import <UIKit/UIKit.h>

NS_ASSUME_NONNULL_BEGIN

typedef void (^MargeloFirstDrawnFinishedBlock)(double timestampMs);

@interface MargeloMeasurementViewObjC : UIView
@property (nonatomic, copy, nullable) MargeloFirstDrawnFinishedBlock onFirstDrawnFinished;
@end

NS_ASSUME_NONNULL_END
