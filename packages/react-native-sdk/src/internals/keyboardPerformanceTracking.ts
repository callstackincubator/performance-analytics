import { Keyboard, type KeyboardEvent } from 'react-native';

const KEYBOARD_SHOW_MEASURE_NAME = 'app.keyboard.show';
const KEYBOARD_HIDE_MEASURE_NAME = 'app.keyboard.hide';

const subscriptions: { remove(): void }[] = [];

type KeyboardTransitionEventName = 'keyboardDidShow' | 'keyboardDidHide';

type KeyboardMeasureDetail = {
  category: 'keyboard';
  event_name: KeyboardTransitionEventName;
  keyboard_height?: number;
  duration_ms?: number;
};

function toFiniteNumber(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return undefined;
  }
  return value;
}

function buildKeyboardMeasureDetail(
  eventName: KeyboardTransitionEventName,
  event: KeyboardEvent
): KeyboardMeasureDetail {
  const detail: KeyboardMeasureDetail = {
    category: 'keyboard',
    event_name: eventName,
  };

  const keyboardHeight = toFiniteNumber(event.endCoordinates?.height);
  if (keyboardHeight !== undefined) {
    detail.keyboard_height = keyboardHeight;
  }

  const durationMs = toFiniteNumber(event.duration);
  if (durationMs !== undefined) {
    detail.duration_ms = durationMs;
  }

  return detail;
}

function emitKeyboardMeasure(
  measureName: string,
  eventName: KeyboardTransitionEventName,
  event: KeyboardEvent
): void {
  const now = performance.now();
  performance.measure(measureName, {
    start: now,
    end: now,
    detail: buildKeyboardMeasureDetail(eventName, event),
  });
}

export function installKeyboardPerformanceTracking(): void {
  if (subscriptions.length > 0) {
    return;
  }

  let keyboardVisible = Keyboard.isVisible();

  const showSubscription = Keyboard.addListener('keyboardDidShow', (event) => {
    if (keyboardVisible) {
      return;
    }

    keyboardVisible = true;
    emitKeyboardMeasure(KEYBOARD_SHOW_MEASURE_NAME, 'keyboardDidShow', event);
  });
  subscriptions.push(showSubscription);

  const hideSubscription = Keyboard.addListener('keyboardDidHide', (event) => {
    if (!keyboardVisible) {
      return;
    }

    keyboardVisible = false;
    emitKeyboardMeasure(KEYBOARD_HIDE_MEASURE_NAME, 'keyboardDidHide', event);
  });
  subscriptions.push(hideSubscription);
}

export function uninstallKeyboardPerformanceTracking(): void {
  for (const subscription of subscriptions) subscription.remove();
  subscriptions.length = 0;
}
