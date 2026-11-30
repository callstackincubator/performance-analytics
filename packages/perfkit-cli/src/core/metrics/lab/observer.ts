import type { MeasureRecord } from '../../../report.ts';

/** The launch argument the SDK reads for the lab sample interval (the only channel on a physical iPhone; env does not reach it). */
export const LAB_INTERVAL_ARG = 'PERFKIT_LAB_INTERVAL_MS';
/** Mirrors `LabMode.defaultLabIntervalMs` and `labIntervalFloorMs` in the SDK (LabMode.swift). */
export const LAB_DEFAULT_INTERVAL_MS = 100;
export const LAB_MIN_INTERVAL_MS = 100;

/** The interval `PERFKIT_LAB_INTERVAL_MS` asks for, or undefined for the SDK default. Throws on a value the SDK would silently clamp. */
export function labIntervalFromEnv(env: Record<string, string | undefined> = process.env): number | undefined {
  const raw = env[LAB_INTERVAL_ARG];
  if (raw === undefined || raw === '') return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < LAB_MIN_INTERVAL_MS) throw new Error(`${LAB_INTERVAL_ARG}=${raw}: expected a number of milliseconds, at least ${LAB_MIN_INTERVAL_MS}`);
  return n;
}

/**
 * Measured on an iPhone 17 Pro Max (ticket 3.5, see README "Observer cost"): idle-screen CPU of the whole app with the in-app sampler at
 * each interval, pp of one core, p50. The app does nothing else then, so this is an upper bound on the sampler's own cost. Only intervals
 * whose idle windows were clean are listed: at 500 and 1000 ms the window snaps out by up to a second, over the harness's own work
 * after `run`, and the figure (0.4 and 1.3) measures that instead of the sampler.
 */
export const OBSERVER_CPU_PP: Readonly<Record<number, number>> = { 100: 0.2, 250: 0.3 };

/** Android (README "Observer cost"): upper bound on a Samsung SM-S908E (Android 15, Release, battery saver on). Idle Home screen, 8 s windows, 3 interleaved runs per variant, p50: the 100 ms sampler vs the same build sampling every 2 s (9.6-10.1 %) was within the method's resolution; the kept-open reads build ran 0.9-1 pp below the reopening one. 1.0 pp is therefore a ceiling, not a measured cost. */
export const ANDROID_OBSERVER_CPU_PP: Readonly<Record<number, number>> = { 100: 1.0 };

export type LabObserver = {
  /** Interval the in-app sampler ran at. */
  sampleIntervalMs: number;
  /** Calibrated upper bound of that sampler's cost, pp of one core (see `OBSERVER_CPU_PP`); absent for an interval that was not calibrated. */
  calibratedCpuPp?: number;
  /** Android only: mean cost (µs) of one sample's reads (process CPU time + `/proc/self/status`), as the app measured it in this run. */
  sampleReadUs?: number;
  /** Measured in this run: how much wider than `run` the CPU window got (`windowMs` − the run's own time), over measured iterations. */
  windowEdge?: { p50Ms: number; p95Ms: number; n: number };
};

const nearestRank = (sorted: number[], p: number): number => sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)];

/** `android` is passed on Android runs: its calibration table and the app's own per-sample read cost. */
export function observerMeta(sampleIntervalMs: number, measures: MeasureRecord[], android?: { readUs?: number }): LabObserver {
  const edges: number[] = [];
  for (const m of measures) for (const it of m.iterations) if (it.phase === 'measured' && it.windowMs !== undefined && it.run.pass) edges.push(Math.max(0, it.windowMs - it.run.ms));
  edges.sort((a, b) => a - b);
  const cost = (android ? ANDROID_OBSERVER_CPU_PP : OBSERVER_CPU_PP)[sampleIntervalMs];
  return {
    sampleIntervalMs,
    ...(cost !== undefined ? { calibratedCpuPp: cost } : {}),
    ...(android?.readUs !== undefined ? { sampleReadUs: Math.round(android.readUs) } : {}),
    ...(edges.length ? { windowEdge: { p50Ms: Math.round(nearestRank(edges, 0.5)), p95Ms: Math.round(nearestRank(edges, 0.95)), n: edges.length } } : {}),
  };
}

/** One line for the report headers: `lab sampler 250 ms · ≈0.4 pp CPU · window +180/+320 ms (p50/p95)`. */
export function observerLine(o: LabObserver): string {
  const parts = [`lab sampler ${o.sampleIntervalMs} ms`];
  if (o.sampleReadUs !== undefined) parts.push(`${o.sampleReadUs} µs read per sample`);
  parts.push(o.calibratedCpuPp !== undefined ? `≤${o.calibratedCpuPp} pp CPU (calibrated)` : 'cost not calibrated for this interval');
  if (o.windowEdge) parts.push(`window +${o.windowEdge.p50Ms}/+${o.windowEdge.p95Ms} ms (p50/p95, n=${o.windowEdge.n})`);
  return parts.join(' · ');
}
