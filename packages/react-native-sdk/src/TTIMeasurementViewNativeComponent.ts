import type { HostComponent, ViewProps } from 'react-native';
import codegenNativeComponent from 'react-native/Libraries/Utilities/codegenNativeComponent';
// @ts-expect-error - CodegenTypes is used by codegen at build time
import type { Double, DirectEventHandler } from 'react-native/Libraries/Types/CodegenTypes';

type TTIMeasuredEvent = {
  timestampMs: Double;
  ttiDurationMs: Double;
};

export interface NativeProps extends ViewProps {
  onTTIMeasured?: DirectEventHandler<TTIMeasuredEvent> | null;
}

export default codegenNativeComponent<NativeProps>(
  'TTIMeasurementView'
) as HostComponent<NativeProps>;
