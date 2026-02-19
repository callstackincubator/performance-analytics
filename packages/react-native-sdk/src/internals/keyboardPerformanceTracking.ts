import { Keyboard, type KeyboardEvent } from 'react-native';

const KEYBOARD_SHOW_MEASURE_NAME = 'margelo.keyboard.show';
const KEYBOARD_HIDE_MEASURE_NAME = 'margelo.keyboard.hide';

let didInstallKeyboardPerformanceTracking = false;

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
  if (didInstallKeyboardPerformanceTracking) {
    return;
  }

  let keyboardVisible = Keyboard.isVisible();

  Keyboard.addListener('keyboardDidShow', (event) => {
    if (keyboardVisible) {
      return;
    }

    keyboardVisible = true;
    emitKeyboardMeasure(KEYBOARD_SHOW_MEASURE_NAME, 'keyboardDidShow', event);
  });

  Keyboard.addListener('keyboardDidHide', (event) => {
    if (!keyboardVisible) {
      return;
    }

    keyboardVisible = false;
    emitKeyboardMeasure(KEYBOARD_HIDE_MEASURE_NAME, 'keyboardDidHide', event);
  });

  didInstallKeyboardPerformanceTracking = true;
}
