import { AppState, Platform } from 'react-native';
import { getAppStartType } from './startupMarks';

const APP_FOREGROUND_MEASURE_NAME = 'app.foreground';
const APP_BACKGROUND_MEASURE_NAME = 'app.background';

const subscriptions: { remove(): void }[] = [];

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
  if (subscriptions.length > 0) {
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

  const changeSubscription = AppState.addEventListener(
    'change',
    (nextState) => {
      if (nextState === previousState) {
        return;
      }

      if (!isForeground && isActiveState(nextState)) {
        emitForeground(nextState);
      } else if (isForeground && !isActiveState(nextState)) {
        emitBackground(nextState);
      }

      previousState = nextState;
    }
  );
  subscriptions.push(changeSubscription);

  // Android can report focus/blur without a reliable change event on every transition.
  // iOS does not support these event types (only appStateDidChange and memoryWarning).
  if (Platform.OS === 'android') {
    const focusSubscription = AppState.addEventListener('focus', () => {
      if (isForeground) {
        return;
      }

      const nextState = AppState.currentState;
      emitForeground(nextState);
      previousState = nextState;
    });
    subscriptions.push(focusSubscription);

    const blurSubscription = AppState.addEventListener('blur', () => {
      if (!isForeground) {
        return;
      }

      emitBackground('blur');
      previousState = AppState.currentState;
    });
    subscriptions.push(blurSubscription);
  }
}

export function uninstallAppStatePerformanceTracking(): void {
  for (const subscription of subscriptions) subscription.remove();
  subscriptions.length = 0;
}
