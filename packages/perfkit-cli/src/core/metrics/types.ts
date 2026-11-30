import type { Display } from './lab/display.ts';
import type { Frames } from './lab/frames.ts';

/** Where the metrics come from. FPS (Perfetto) is Android-physical-device only; iOS reports jank instead. */
export type MetricsTarget = { platform: 'ios' | 'android'; kind: 'simulator' | 'emulator' | 'device'; id: string };

/** A running collector. `closed` resolves with the reason once it ends by itself or after `stop()`. */
export type Monitor = { stop(): Promise<void>; closed: Promise<Error> };

/**
 * One CPU/RAM reading. `at` is the HOST time (performance.now(), ms) the sample arrived, which is what windows are
 * matched against, so device and host clocks never need aligning. `deviceUs` is the device's own timestamp of the
 * sample (used only for the wall-time denominator). `cpuTimeUs` is the cumulative process CPU time. `epoch` changes when
 * the collector restarts (new process), so counters of different epochs are never subtracted.
 */
export type CpuSample = { at: number; deviceUs: number; cpuTimeUs: number; memoryBytes: number; epoch: number };

/** One display-FPS bucket ending at host time `at` (ms) and lasting `intervalMs`. A later sample with the same `key` replaces it. */
export type FpsSample = { at: number; intervalMs: number; fps: number | null; key: string };

export type Reduced = {
  /** % of one core (100 = one full core) over the bracketed window, or null. */
  cpu: number | null;
  /** Peak memory in MB (iOS physical footprint, Android RssAnon + VmSwap) over samples inside the window, or null. */
  memory: number | null;
  /** Mean display FPS of the buckets overlapping the window, or null (simulator/emulator, or no bucket). */
  fps: number | null;
  /** Wall time the CPU figure covers (the samples bracketing the window), else the window itself. */
  windowMs: number;
  /** CPU samples used (the bracket, inclusive). */
  sampleCount: number;
};

export type IterationMetrics = Reduced & {
  /** initialDisplay / fullDisplay from the app's events (iOS lab only); absent when none was asked for. */
  display?: Display;
  /** jank / hitch from the app's `app.frames` events (iOS lab only), same window as cpu/memory. */
  frames?: Frames;
  /** Why part of the window is missing (collector gap, timeout), if it is. */
  gap?: string;
};

export const errorMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));
