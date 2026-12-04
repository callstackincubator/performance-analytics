import CallstackPerformanceAnalytics
import NitroUIApp
import NitroUIDev
import NitroUIRuntime
import UIKit

@main
final class AppDelegate: NitroUIAppDelegate {
  override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    CallstackPerformanceAnalytics.preRegisterBackgroundTaskIfNeeded()
    CallstackPerformanceAnalytics.shared.startAutomaticLifecycleTracking()
    nitroUIRegisterAppModules()
    registerDevLoader()
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }
}
