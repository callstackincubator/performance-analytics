import { codegenNativeComponent } from 'react-native';
import type { CodegenTypes, HostComponent, ViewProps } from 'react-native';

type TTIMeasuredEvent = {
  timestampMs: CodegenTypes.Double;
  ttiDurationMs: CodegenTypes.Double;
};

export interface NativeProps extends ViewProps {
  onTTIMeasured?: CodegenTypes.DirectEventHandler<TTIMeasuredEvent> | null;
}

export default codegenNativeComponent<NativeProps>(
  'TTIMeasurementView'
) as HostComponent<NativeProps>;
