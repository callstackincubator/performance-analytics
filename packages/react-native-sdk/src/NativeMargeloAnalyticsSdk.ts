import {
  TurboModuleRegistry,
  type CodegenTypes,
  type TurboModule,
} from 'react-native';

export type ThreadBenchmarkResult = {
  name: string;
  threadId: number;
  elapsedMs: number;
  threadCpuMs: number;
  countersAvailable: boolean;
  instructions?: number;
  cycles?: number;
  timeEnabledNs?: number;
  timeRunningNs?: number;
  counterErrno?: number;
};

export interface Spec extends TurboModule {
  setup(
    host: string,
    apiKey: string,
    sampleIntervalMs: number,
    enableBackgroundSampling: boolean,
    autoInjectFCP: boolean,
    enableTouchTracking: boolean
  ): void;
  recordMetric(
    name: string,
    timestampMs: number,
    metrics: CodegenTypes.UnsafeObject,
    dimensions: CodegenTypes.UnsafeObject
  ): void;
  beginThreadBenchmark(name: string): number;
  endThreadBenchmark(handle: number): ThreadBenchmarkResult;
  configureLab(
    sampleIntervalMs: number | null,
    metrics: Array<string> | null
  ): void;
  labWindow(open: boolean, maxMs: number): void;
  labEvent(
    name: string,
    kind: string,
    startMs: number,
    durationMs: number
  ): void;
  isLabEnabled(): boolean;
  getStartupMarks(): {
    processStart?: number;
    launchStart?: number;
    startType?: 'cold' | 'warm';
  };
  markFrameScope(
    screen: string,
    phase: string,
    from: string,
    transition: string
  ): void;
  finishFrameTransition(transition: string, outcome: string): void;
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
