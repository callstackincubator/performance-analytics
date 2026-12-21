import MargeloAnalyticsSdk from './NativeMargeloAnalyticsSdk';
import { installAutoLifecycleKeyboardTracking } from './internals/installAutoLifecycleKeyboardTracking';
import { getAppStartType } from './internals/startupMarks';
import { installLabEvents } from './internals/labEvents';
import { createMeasurements } from './measurements';
import type { AnalyticsConfig } from './AnalyticsConfig';
import type { DebugStoredPayloadFiles } from './types';

const { record, onRender } = createMeasurements(MargeloAnalyticsSdk);
export { onRender };

/** Records performance data and uploads it to your instance in chunks. */
export const PerformanceAnalytics = {
  /** Configure the instance and begin recording this app process's session. */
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
    const hostUrl = host.toString();
    const sampleIntervalMs = config.sampleIntervalMs ?? 10_000;
    const enableBackgroundSampling = config.enableBackgroundSampling ?? false;
    const autoInjectFCP = config.autoInjectFCP ?? true;
    const enableTouchTracking = config.enableTouchTracking ?? true;

    if (config.lab) {
      MargeloAnalyticsSdk.configureLab(
        config.lab.sampleIntervalMs ?? null,
        config.lab.metrics ?? null
      );
    }

    MargeloAnalyticsSdk.setup(
      hostUrl,
      apiKey,
      sampleIntervalMs,
      enableBackgroundSampling,
      autoInjectFCP,
      enableTouchTracking
    );
    installAutoLifecycleKeyboardTracking();
    getAppStartType();
    installLabEvents();
  },

  /** Queue a named event with numeric metrics and units. Returns false on invalid input. */
  record,

  /** The first visible launch type, or undefined while its native anchor is unavailable. */
  getAppStartType,

  /** Queue the current samples for upload without ending this process’s session. */
  flushNow(): void {
    MargeloAnalyticsSdk.flushNow();
  },

  /**
   * Lab mode only (no-op otherwise): a measurement window keeps the lab sampler running but suspends all lab
   * network traffic, so the observer does not perturb what it measures. `open(maxMs)` buffers in memory until
   * `close()` or `maxMs` (capped at 60 s) elapses; closing flushes the buffer and re-syncs the clock.
   */
  lab: {
    open(maxMs = 30_000): void {
      MargeloAnalyticsSdk.labWindow(true, maxMs);
    },
    close(): void {
      MargeloAnalyticsSdk.labWindow(false, 0);
    },
  },

  /** Read the current and pending session files for debugging. */
  readStoredPayloadFilesForDebug(): Promise<DebugStoredPayloadFiles> {
    return MargeloAnalyticsSdk.readStoredPayloadFilesForDebug();
  },
};
