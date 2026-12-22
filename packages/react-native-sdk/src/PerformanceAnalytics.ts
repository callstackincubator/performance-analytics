import MargeloAnalyticsSdk from './NativeMargeloAnalyticsSdk';
import {
  installAutoLifecycleKeyboardTracking,
  uninstallAutoLifecycleKeyboardTracking,
} from './internals/installAutoLifecycleKeyboardTracking';
import { getAppStartType } from './internals/startupMarks';
import { installLabEvents } from './internals/labEvents';
import { configureNavigation } from './screenNavigation';
import { createMeasurements } from './measurements';
import type { AnalyticsConfig } from './AnalyticsConfig';
import type { DebugStoredPayloadFiles } from './types';

let enabled = false;
const { record, onRender } = createMeasurements(
  MargeloAnalyticsSdk,
  () => enabled
);
export { onRender };

/** Records performance data and uploads it to your instance in chunks. */
export const PerformanceAnalytics = {
  /** Configure the instance and begin recording this app process's session. */
  init(config: AnalyticsConfig): void {
    const host = new URL(config.host);
    const debugHttp = __DEV__ && host.protocol === 'http:';
    if (host.protocol !== 'https:' && !debugHttp) {
      throw new Error('The SDK host must use HTTPS outside development.');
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
    const enableTouchTracking = config.enableTouchTracking ?? false;

    if (config.lab) {
      MargeloAnalyticsSdk.configureLab(config.lab.sampleIntervalMs ?? null);
    }

    MargeloAnalyticsSdk.setup(
      hostUrl,
      apiKey,
      sampleIntervalMs,
      enableBackgroundSampling,
      autoInjectFCP,
      enableTouchTracking
    );
    enabled = true;
    configureNavigation(MargeloAnalyticsSdk);
    installAutoLifecycleKeyboardTracking();
    getAppStartType();
    installLabEvents();
  },

  /** Stop production collection and discard unsent data. Call init again only after opt-in. */
  withdrawConsent(): void {
    enabled = false;
    configureNavigation(undefined);
    uninstallAutoLifecycleKeyboardTracking();
    MargeloAnalyticsSdk.withdrawConsent();
  },

  /** Queue a named event with numeric metrics and units. Returns false on invalid input. */
  record,

  /** The first visible launch type, or undefined while its native anchor is unavailable. */
  getAppStartType,

  /** Queue the current samples for upload without ending this process’s session. */
  flushNow(): void {
    MargeloAnalyticsSdk.flushNow();
  },

  /** Read the current and pending session files for debugging. */
  readStoredPayloadFilesForDebug(): Promise<DebugStoredPayloadFiles> {
    return MargeloAnalyticsSdk.readStoredPayloadFilesForDebug();
  },
};
