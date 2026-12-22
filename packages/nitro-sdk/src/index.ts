import { PerformanceAnalytics as NativePerformanceAnalytics } from './PerformanceAnalytics.nitro';

export interface AnalyticsConfig {
  host: string;
  apiKey: string;
  sampleIntervalMs?: number;
  enableBackgroundSampling?: boolean;
  autoInjectFCP?: boolean;
  enableTouchTracking?: boolean;
}

const native = new NativePerformanceAnalytics();
// The native timer represents its interval in signed 64-bit nanoseconds.
const maxIntervalMs = Math.floor(2 ** 63 / 1_000_000);

export const PerformanceAnalytics = {
  init(config: AnalyticsConfig): void {
    const host = new URL(config.host);
    if (host.protocol !== 'https:' && host.protocol !== 'http:') {
      throw new Error('The SDK host must use HTTP or HTTPS.');
    }
    if (host.username || host.password || host.search || host.hash) {
      throw new Error(
        'The SDK host must not contain credentials, a query, or a fragment.'
      );
    }
    const apiKey = config.apiKey.trim();
    if (apiKey.length === 0) {
      throw new Error('The SDK apiKey must be a project ingest key.');
    }
    const interval = config.sampleIntervalMs ?? 10_000;
    if (!Number.isFinite(interval) || interval > maxIntervalMs) {
      throw new Error('sampleIntervalMs exceeds the native timer range.');
    }
    native.setup(
      host.href,
      apiKey,
      interval,
      config.enableBackgroundSampling ?? false,
      config.autoInjectFCP ?? true,
      config.enableTouchTracking ?? false
    );
  },

  withdrawConsent(): void {
    native.withdrawConsent();
  },

  flushNow(): void {
    native.flushNow();
  },
};

export { ThreadBenchmark, type ThreadBenchmarkResult } from './ThreadBenchmark.nitro';
