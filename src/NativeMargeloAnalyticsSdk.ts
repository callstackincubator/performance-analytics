import { TurboModuleRegistry, type TurboModule } from 'react-native';

export interface Spec extends TurboModule {
  setup(
    apiToken: string,
    sampleIntervalMs: number,
    enableBackgroundSampling: boolean
  ): void;
  flushNow(): void;
}

export default TurboModuleRegistry.getEnforcing<Spec>('MargeloAnalyticsSdk');
