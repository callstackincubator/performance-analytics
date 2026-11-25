import { codegenNativeComponent } from 'react-native';
import type { CodegenTypes, HostComponent, ViewProps } from 'react-native';

type FirstDrawnFinishedEvent = {
  timestampMs: CodegenTypes.Double;
  uptimeMs: CodegenTypes.Double;
};

export interface NativeProps extends ViewProps {
  onFirstDrawnFinished?: CodegenTypes.DirectEventHandler<FirstDrawnFinishedEvent> | null;
}

export default codegenNativeComponent<NativeProps>(
  'MeasurementView'
) as HostComponent<NativeProps>;
