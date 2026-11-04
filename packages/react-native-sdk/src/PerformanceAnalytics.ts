import MargeloAnalyticsSdk from './NativeMargeloAnalyticsSdk';
import { installAutoLifecycleKeyboardTracking } from './internals/installAutoLifecycleKeyboardTracking';
import type { AnalyticsConfig } from './AnalyticsConfig';
import type { DebugStoredPayloadFiles } from './types';

/** Records performance data and uploads completed sessions to a PerfKit instance. */
export const PerformanceAnalytics = {
  /** Configure the instance and begin recording this app process's session. */
  init(config: AnalyticsConfig): void {
    const host = new URL(config.host);
    if (host.protocol !== 'https:' && host.protocol !== 'http:') {
      throw new Error('PerfKit host must use HTTP or HTTPS.');
    }
    if (host.username || host.password || host.search || host.hash) {
      throw new Error(
        'PerfKit host must not contain credentials, a query, or a fragment.'
      );
    }
    const apiKey = config.apiKey.trim();
    if (apiKey.length === 0) {
      throw new Error('PerfKit apiKey must be a project ingest key.');
    }
    const hostUrl = host.toString();
    const sampleIntervalMs = config.sampleIntervalMs ?? 10_000;
    const enableBackgroundSampling = config.enableBackgroundSampling ?? false;
    const autoInjectTTI = config.autoInjectTTI ?? true;
    const enableTouchTracking = config.enableTouchTracking ?? true;

    MargeloAnalyticsSdk.setup(
      hostUrl,
      apiKey,
      sampleIntervalMs,
      enableBackgroundSampling,
      autoInjectTTI,
      enableTouchTracking
    );
    installAutoLifecycleKeyboardTracking();
  },

  /** Persist current samples and upload completed sessions; the active session stays local. */
  flushNow(): void {
    MargeloAnalyticsSdk.flushNow();
  },

  /** Read the current and pending session files for debugging. */
  readStoredPayloadFilesForDebug(): Promise<DebugStoredPayloadFiles> {
    return MargeloAnalyticsSdk.readStoredPayloadFilesForDebug();
  },
};
