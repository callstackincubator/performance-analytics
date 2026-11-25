import { AppState, Platform } from 'react-native';
import { getAppStartType } from './startupMarks';

const APP_FOREGROUND_MEASURE_NAME = 'app.foreground';
const APP_BACKGROUND_MEASURE_NAME = 'app.background';

let didInstallAppStatePerformanceTracking = false;

type AppStateTransitionValue = string | null | undefined;

function normalizeAppState(state: AppStateTransitionValue): string {
  return typeof state === 'string' && state.length > 0 ? state : 'unknown';
}

function isActiveState(state: AppStateTransitionValue): boolean {
  return state === 'active';
}

function emitAppStateTransitionMeasure(
  measureName: string,
  previousState: AppStateTransitionValue,
  nextState: AppStateTransitionValue
): void {
  const now = performance.now();
  performance.measure(measureName, {
    start: now,
    end: now,
    detail: {
      category: 'app_state',
      previous_state: normalizeAppState(previousState),
      next_state: normalizeAppState(nextState),
    },
  });
}

export function installAppStatePerformanceTracking(): void {
  if (didInstallAppStatePerformanceTracking) {
    return;
  }

  let previousState = AppState.currentState;
  let isForeground = isActiveState(previousState);

  const emitForeground = (nextState: AppStateTransitionValue): void => {
    getAppStartType();
    emitAppStateTransitionMeasure(
      APP_FOREGROUND_MEASURE_NAME,
      previousState,
      nextState
    );
    isForeground = true;
  };

  const emitBackground = (nextState: AppStateTransitionValue): void => {
    emitAppStateTransitionMeasure(
      APP_BACKGROUND_MEASURE_NAME,
      previousState,
      nextState
    );
    isForeground = false;
  };

  AppState.addEventListener('change', (nextState) => {
    if (nextState === previousState) {
      return;
    }

    if (!isForeground && isActiveState(nextState)) {
      emitForeground(nextState);
    } else if (isForeground && !isActiveState(nextState)) {
      emitBackground(nextState);
    }

    previousState = nextState;
  });

  // Android can report focus/blur without a reliable change event on every transition.
  // iOS does not support these event types (only appStateDidChange and memoryWarning).
  if (Platform.OS === 'android') {
    AppState.addEventListener('focus', () => {
      if (isForeground) {
        return;
      }

      const nextState = AppState.currentState;
      emitForeground(nextState);
      previousState = nextState;
    });

    AppState.addEventListener('blur', () => {
      if (!isForeground) {
        return;
      }

      emitBackground('blur');
      previousState = AppState.currentState;
    });
  }

  didInstallAppStatePerformanceTracking = true;
}
