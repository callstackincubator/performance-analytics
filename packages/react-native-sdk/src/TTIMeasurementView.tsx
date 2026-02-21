import type { ViewProps } from 'react-native';
import type { NativeSyntheticEvent } from 'react-native';
import NativeTTIMeasurementView from './TTIMeasurementViewNativeComponent';

export interface TTIMeasuredEvent {
  timestampMs: number;
  ttiDurationMs: number;
}

export interface TTIMeasurementViewProps extends ViewProps {
  onTTIMeasured?: (event: TTIMeasuredEvent) => void;
}

export function TTIMeasurementView({
  onTTIMeasured,
  ...props
}: TTIMeasurementViewProps) {
  return (
    <NativeTTIMeasurementView
      {...props}
      onTTIMeasured={
        onTTIMeasured
          ? (event: NativeSyntheticEvent<TTIMeasuredEvent>) =>
              onTTIMeasured(event.nativeEvent)
          : undefined
      }
    />
  );
}
