import { Android, type HybridObject } from 'nitro-core';

export * from '#nitro/ThreadBenchmark';

export interface ThreadBenchmarkResult {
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
}

@Android({
  language: 'kotlin',
  implementation: { className: 'HybridThreadBenchmark' },
})
export declare class ThreadBenchmark extends HybridObject {
  public constructor(name: string);
  end(): ThreadBenchmarkResult;
}
