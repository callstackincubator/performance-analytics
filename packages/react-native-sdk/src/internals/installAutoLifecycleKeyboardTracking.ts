import { installAppStatePerformanceTracking } from './appStatePerformanceTracking';
import { installKeyboardPerformanceTracking } from './keyboardPerformanceTracking';

let didInstallAutoLifecycleKeyboardTracking = false;

export function installAutoLifecycleKeyboardTracking(): void {
  if (didInstallAutoLifecycleKeyboardTracking) {
    return;
  }

  installAppStatePerformanceTracking();
  installKeyboardPerformanceTracking();
  didInstallAutoLifecycleKeyboardTracking = true;
}
