import { Android, iOS, type HybridObject } from 'nitro-core';

export * from '#nitro/PerfKit';

@iOS({ language: 'swift', implementation: { className: 'HybridPerfKit' } })
@Android({ language: 'kotlin', implementation: { className: 'HybridPerfKit' } })
export declare class PerfKit extends HybridObject {
  public constructor();
  setup(
    host: string,
    apiKey: string,
    sampleIntervalMs: number,
    enableBackgroundSampling: boolean,
    autoInjectFCP: boolean,
    enableTouchTracking: boolean
  ): void;
  flushNow(): void;
}
