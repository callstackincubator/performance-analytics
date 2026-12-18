import type { Display } from './lab/display.ts';
import type { Frames } from './lab/frames.ts';
import type { UnmockedHit } from './lab/unmocked.ts';

/** Where the metrics come from: the app's perfkit-sdk lab stream, on both platforms. */
export type MetricsTarget = { platform: 'ios' | 'android'; kind: 'simulator' | 'emulator' | 'device'; id: string };

/**
 * One CPU/RAM reading. `at` is the HOST time (performance.now(), ms) the sample arrived, which is what windows are
 * matched against, so device and host clocks never need aligning. `deviceUs` is the device's own timestamp of the
 * sample (used only for the wall-time denominator). `cpuTimeUs` is the cumulative process CPU time. `epoch` changes when
 * the collector restarts (new process), so counters of different epochs are never subtracted.
 */
export type CpuSample = { at: number; deviceUs: number; cpuTimeUs: number; memoryBytes: number; epoch: number };

export type Reduced = {
  /** % of one core (100 = one full core) over the bracketed window, or null. */
  cpu: number | null;
  /**
   * App start windows only (else null): ms of CPU the new process used from its start to the end of the window, the work behind `cpu`.
   * A start's window is as long as the start itself, so `cpu` falls when single-threaded work makes the start slower; this does not.
   */
  cpuTime: number | null;
  /** Peak memory in MB (iOS physical footprint, Android RssAnon + VmSwap) over samples inside the window, or null. */
  memory: number | null;
  /** Wall time the CPU figure covers (the samples bracketing the window), else the window itself. */
  windowMs: number;
  /** CPU samples used (the bracket, inclusive). */
  sampleCount: number;
};

export type IterationMetrics = Reduced & {
  /** initialDisplay / fullDisplay from the app's events (lab events); absent when none was asked for. */
  display?: Display;
  /** jank / hitch from the app's `app.frames` events, same window as cpu/memory. */
  frames?: Frames;
  /** Unmocked requests (blocked or passed through) that started, or were in flight, inside the window. Absent when there were none. */
  unmocked?: UnmockedHit[];
  /** Why part of the window is missing (collector gap, timeout), if it is. */
  gap?: string;
};

export const errorMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));
