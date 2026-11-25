// eslint-disable-next-line @typescript-eslint/no-unused-vars -- Referenced by the documentation link.
import type { PerformanceAnalytics } from './PerformanceAnalytics';

/** Configuration passed to {@linkcode PerformanceAnalytics.init}. */
export type AnalyticsConfig = {
  /** Base URL of your PerfKit instance, such as `https://perf.example.com`. */
  host: string;
  /** Ingest key created for this app's project in the PerfKit dashboard. */
  apiKey: string;
  /** Sampling interval in milliseconds. @default 10000 */
  sampleIntervalMs?: number;
  /** Continue sampling while the app is in the background. @default false */
  enableBackgroundSampling?: boolean;
  /** Measure the React root's first contentful paint automatically. @default true */
  autoInjectFCP?: boolean;
  /** Record touch interactions automatically. @default true */
  enableTouchTracking?: boolean;
};
