import {
  installAppStatePerformanceTracking,
  uninstallAppStatePerformanceTracking,
} from './appStatePerformanceTracking';
import {
  installKeyboardPerformanceTracking,
  uninstallKeyboardPerformanceTracking,
} from './keyboardPerformanceTracking';

export function installAutoLifecycleKeyboardTracking(): void {
  installAppStatePerformanceTracking();
  installKeyboardPerformanceTracking();
}

export function uninstallAutoLifecycleKeyboardTracking(): void {
  uninstallKeyboardPerformanceTracking();
  uninstallAppStatePerformanceTracking();
}
