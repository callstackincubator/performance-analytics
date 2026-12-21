// eslint-disable-next-line @typescript-eslint/no-unused-vars -- Referenced by the documentation link.
import type { PerformanceAnalytics } from './PerformanceAnalytics';

/** Configuration passed to {@linkcode PerformanceAnalytics.init}. */
export type AnalyticsConfig = {
  /** Base URL of your instance, such as `https://perf.example.com`. */
  host: string;
  /** Ingest key created for this app's project in your dashboard. */
  apiKey: string;
  /** Sampling interval in milliseconds. @default 10000 */
  sampleIntervalMs?: number;
  /** Continue sampling while the app is in the background. @default false */
  enableBackgroundSampling?: boolean;
  /** Measure the React root's first contentful paint automatically. @default true */
  autoInjectFCP?: boolean;
  /** Record touch interactions automatically. @default true */
  enableTouchTracking?: boolean;
  /**
   * Local-only lab mode options for `callstack regression`. Honored only in builds compiled with the `CALLSTACK_REGRESSION_LAB`
   * flag and given a lab host out-of-band (launch argument or env `CALLSTACK_REGRESSION_LAB_HOST`); otherwise ignored
   * with a native warning. The lab host never goes in `host`. Lab mode needs no app code: it is switched on
   * by the build, so this option only tunes it.
   */
  lab?: LabConfig;
};

/** Tunables for local-only lab mode. See {@linkcode AnalyticsConfig.lab}. */
export type LabConfig = {
  /** Lab sampling interval in ms; floor 100. @default 100 */
  sampleIntervalMs?: number;
  /** Metrics to stream. An empty list keeps only frames and events. @default ['cpu', 'memory'] */
  metrics?: Array<'cpu' | 'memory'>;
};
