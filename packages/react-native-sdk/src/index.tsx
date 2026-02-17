import MargeloAnalyticsSdk from './NativeMargeloAnalyticsSdk';
import type { AnalyticsConfig } from './types';

const DEFAULT_SAMPLE_INTERVAL_MS = 10_000;
const DEFAULT_ENABLE_BACKGROUND_SAMPLING = false;

export const PerformanceAnalytics = {
  init(config: AnalyticsConfig): void {
    const sampleIntervalMs =
      config.sampleIntervalMs ?? DEFAULT_SAMPLE_INTERVAL_MS;
    const enableBackgroundSampling =
      config.enableBackgroundSampling ?? DEFAULT_ENABLE_BACKGROUND_SAMPLING;

    MargeloAnalyticsSdk.setup(
      config.apiToken,
      sampleIntervalMs,
      enableBackgroundSampling
    );
  },

  flushNow(): void {
    MargeloAnalyticsSdk.flushNow();
  },
};

export type { AnalyticsConfig } from './types';
export { reactNavigationIntegration } from './integrations/reactNavigationIntegration';
export type {
  ReactNavigationIntegration,
  ReactNavigationIntegrationOptions,
} from './integrations/reactNavigationIntegration';

export default PerformanceAnalytics;
