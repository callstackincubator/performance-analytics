import type { ViewProps } from 'react-native';
import type { NativeSyntheticEvent } from 'react-native';
import NativeMeasurementView from './MeasurementViewNativeComponent';

export interface FirstDrawnFinishedEvent {
  /** Unix time in milliseconds, captured on the native UI thread. */
  timestampMs: number;
  /** Native draw time on the same monotonic clock as performance.now(). */
  uptimeMs: number;
}

export interface MeasurementViewProps extends ViewProps {
  onFirstDrawnFinished?: (event: FirstDrawnFinishedEvent) => void;
}

export function MeasurementView({
  onFirstDrawnFinished,
  ...props
}: MeasurementViewProps) {
  return (
    <NativeMeasurementView
      {...props}
      onFirstDrawnFinished={
        onFirstDrawnFinished
          ? (event: NativeSyntheticEvent<FirstDrawnFinishedEvent>) =>
              onFirstDrawnFinished(event.nativeEvent)
          : undefined
      }
    />
  );
}
