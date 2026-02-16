#import <Foundation/Foundation.h>
#import <UIKit/UIKit.h>

#if __has_include("MargeloAnalyticsSdk-Swift.h")
#import "MargeloAnalyticsSdk-Swift.h"
#elif __has_include(<MargeloAnalyticsSdk/MargeloAnalyticsSdk-Swift.h>)
#import <MargeloAnalyticsSdk/MargeloAnalyticsSdk-Swift.h>
#endif

@interface AnalyticsInitializer : NSObject
@end

@implementation AnalyticsInitializer
+ (void)handleDidBecomeActive:(__unused NSNotification *)notification
{
#if __has_include("MargeloAnalyticsSdk-Swift.h")
  [[AnalyticsSDK shared] handleDidBecomeActive];
#endif
}

+ (void)handleDidEnterBackground:(__unused NSNotification *)notification
{
#if __has_include("MargeloAnalyticsSdk-Swift.h")
  [[AnalyticsSDK shared] handleDidEnterBackground];
#endif
}

+ (void)load
{
#if __has_include("MargeloAnalyticsSdk-Swift.h")
  [[AnalyticsSDK shared] handleEarlyInitialization];

  [[NSNotificationCenter defaultCenter] addObserver:self
                                           selector:@selector(handleDidBecomeActive:)
                                               name:UIApplicationDidBecomeActiveNotification
                                             object:nil];
  [[NSNotificationCenter defaultCenter] addObserver:self
                                           selector:@selector(handleDidEnterBackground:)
                                               name:UIApplicationDidEnterBackgroundNotification
                                             object:nil];
#endif
}

@end
