import { Android, iOS, type HybridObject } from 'nitro-core';

export * from '#nitro/PerformanceAnalytics';

@iOS({ language: 'swift', implementation: { className: 'HybridPerformanceAnalytics' } })
@Android({ language: 'kotlin', implementation: { className: 'HybridPerformanceAnalytics' } })
export declare class PerformanceAnalytics extends HybridObject {
  public constructor();
  setup(
    host: string,
    apiKey: string,
    sampleIntervalMs: number,
    enableBackgroundSampling: boolean,
    autoInjectFCP: boolean,
    enableTouchTracking: boolean
  ): void;
  withdrawConsent(): void;
  flushNow(): void;
}
