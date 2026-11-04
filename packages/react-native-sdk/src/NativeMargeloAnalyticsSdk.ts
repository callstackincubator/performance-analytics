import { TurboModuleRegistry, type TurboModule } from 'react-native';

export interface Spec extends TurboModule {
  setup(
    host: string,
    apiKey: string,
    sampleIntervalMs: number,
    enableBackgroundSampling: boolean,
    autoInjectTTI: boolean,
    enableTouchTracking: boolean
  ): void;
  flushNow(): void;
  readStoredPayloadFilesForDebug(): Promise<{
    current: Array<{
      fileName: string;
      content: string;
    }>;
    pending: Array<{
      fileName: string;
      content: string;
    }>;
  }>;
}

export default TurboModuleRegistry.getEnforcing<Spec>('MargeloAnalyticsSdk');
