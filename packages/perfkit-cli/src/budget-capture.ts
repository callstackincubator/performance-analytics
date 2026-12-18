/**
 * `perfkit-cli budget capture`, the pure part: from measured samples to the numbers that get written (pooled p50/p95, headroom, rounding),
 * the rules for `perf.device` (when it is written, updated or refused), and how a platform's new numbers merge into an existing
 * `perf.budget` value without touching the other platform's. The source editing is in budget-source.ts, the orchestration in budget-capture-run.ts.
 */
import { aggregate, METRIC_KEYS, type Metrics, type MetricKey } from './metrics.ts';
import { describeReference, describeRunDevice, matchReference, referenceFromRunDevice, type DeviceInput, type DevicePlatform, type ReferenceSpec, type RunDevice } from './reference-device.ts';
import { runsOf, type PerfReport } from './report.ts';

export const DEFAULT_CAPTURE_RUNS = 5;
export const DEFAULT_HEADROOM_PCT = 20;

export type Limits = { p50: number; p95: number };
export type Captured = Partial<Record<MetricKey, Limits>>;

/** The smallest step a budget of this metric is written in: the captured value (plus headroom) is rounded UP to a multiple of it. */
export function roundingStep(metric: MetricKey, value: number): number {
  switch (metric) {
    case 'initialDisplay':
    case 'fullDisplay':
    case 'cpuTime': // ms
      return value < 100 ? 5 : value < 1000 ? 10 : 50;
    case 'cpu': // % of one core
    case 'memory': // MB
      return 1;
    case 'jank': // % of frames
      return 0.5;
    case 'hitch': // ms per second
      return 1;
  }
}

const clean = (n: number) => Number(n.toFixed(6));

/** `value` plus `headroomPct` percent, rounded up to the metric's step (never below one step: a budget of 0 would fail on any noise). */
export function withHeadroom(metric: MetricKey, value: number, headroomPct: number): number {
  const step = roundingStep(metric, value * (1 + headroomPct / 100));
  const raw = value * (1 + headroomPct / 100);
  return clean(Math.max(step, Math.ceil(clean(raw / step)) * step));
}

/** Measured iterations of a report that count: the measured phase, run passed. Every measure and every run. */
export function measuredSamples(report: PerfReport): { measure: string; metrics: Metrics }[] {
  return runsOf(report).flatMap((run) => run.measures.flatMap((m) => m.iterations.filter((i) => i.phase === 'measured' && i.run.pass).map((i) => ({ measure: m.name, metrics: i.metrics }))));
}

/**
 * Per metric: p50/p95 pooled over every measured iteration of every run (as the report's `crossRun.pooled`), plus headroom, rounded.
 * A test with several `measure()` calls gets the worst of them per stat, because a budget is checked against each measure.
 * Metrics with no samples are returned in `skipped` with the reason, never as zeros.
 */
export function captureLimits(samples: readonly { measure: string; metrics: Metrics }[], headroomPct: number): { limits: Captured; measured: Partial<Record<MetricKey, Limits>>; skipped: { metric: MetricKey; why: string }[] } {
  const limits: Captured = {};
  const measured: Partial<Record<MetricKey, Limits>> = {};
  const skipped: { metric: MetricKey; why: string }[] = [];
  const measures = [...new Set(samples.map((s) => s.measure))];
  const aggs = measures.map((name) => aggregate(samples.filter((s) => s.measure === name).map((s) => s.metrics)));
  for (const metric of METRIC_KEYS) {
    const p50s = aggs.map((a) => a[metric].p50).filter((v): v is number => v !== null);
    const p95s = aggs.map((a) => a[metric].p95).filter((v): v is number => v !== null);
    if (!p50s.length || !p95s.length) {
      skipped.push({ metric, why: NO_DATA[metric] });
      continue;
    }
    const raw50 = Math.max(...p50s);
    const raw95 = Math.max(...p95s);
    measured[metric] = { p50: raw50, p95: raw95 };
    const p50 = withHeadroom(metric, raw50, headroomPct);
    // a rounded p50 must never exceed its p95
    limits[metric] = { p50, p95: Math.max(p50, withHeadroom(metric, raw95, headroomPct)) };
  }
  return { limits, measured, skipped };
}

const NO_DATA: Record<MetricKey, string> = {
  initialDisplay: 'no samples (the test declares no perf.display, or the app reported no paint events)',
  fullDisplay: 'no samples (the test declares no perf.display, or the app reported no paint events)',
  cpu: 'no samples',
  cpuTime: 'no samples (measured by app start tests only)',
  memory: 'no samples',
  jank: 'no frames reported in the measured windows (needs a lab-mode perfkit-sdk build, and iOS 18+ on iOS)',
  hitch: 'no frames reported in the measured windows (needs a lab-mode perfkit-sdk build, and iOS 18+ on iOS)',
};

/** What a `perf.budget(metric, <value>)` call holds: plain limits, or one set per platform. */
export type BudgetValue = { p50?: number; p95?: number } | { ios?: { p50?: number; p95?: number }; android?: { p50?: number; p95?: number } };

/**
 * The value a `perf.budget` call must hold after capturing `limits` for `platform`; the other platform keeps what it had.
 * - no existing value: `{ <platform>: limits }` (the other platform stays unbudgeted);
 * - platform-independent `{ p50, p95 }`: `{ <platform>: limits, <other>: <the old limits> }`, so the other platform keeps its value;
 * - per-platform: only this platform's key changes.
 */
export function mergeBudgetValue(existing: BudgetValue | undefined, platform: DevicePlatform, limits: Limits): BudgetValue {
  const other: DevicePlatform = platform === 'ios' ? 'android' : 'ios';
  if (!existing) return { [platform]: limits };
  const isPlain = 'p50' in existing || 'p95' in existing;
  if (isPlain) return { [platform]: limits, [other]: { ...(existing as { p50?: number; p95?: number }) } } as BudgetValue;
  return { ...(existing as object), [platform]: limits } as BudgetValue;
}

export type ReferenceDecision =
  /** `perf.device` for this platform is not set: write it (with the budgets). */
  | { action: 'write'; device: DeviceInput; note: string }
  /** Same reference device: change the numbers only, leave `perf.device` as it is. */
  | { action: 'numbers-only'; note: string; warnings: string[] }
  /** A different reference device is declared and `--replace-reference` was not given. */
  | { action: 'refuse'; message: string }
  /** `--replace-reference`: overwrite the declared reference with this device. */
  | { action: 'replace'; device: DeviceInput; note: string };

/** Whether capturing on `actual` may write `perf.device` for its platform, given what the test declares (`existing`) for it. */
export function decideReference(existing: ReferenceSpec | undefined, actual: RunDevice, replace: boolean, testTitle?: string): ReferenceDecision {
  const device = referenceFromRunDevice(actual);
  if (!device) return { action: 'refuse', message: `cannot tell which ${actual.platform} device ran (${describeRunDevice(actual)}): no name to write as the reference device` };
  const spec = device[actual.platform] as ReferenceSpec;
  if (!existing) return { action: 'write', device, note: `perf.device: ${describeReference(spec)} (was not set)` };
  const m = matchReference(existing, actual);
  if (m.enforced) return { action: 'numbers-only', note: `perf.device ${describeReference(existing)} is this device: budget numbers updated, perf.device left as it is`, warnings: m.warnings };
  if (replace) return { action: 'replace', device, note: `perf.device: ${describeReference(existing)} -> ${describeReference(spec)} (--replace-reference)` };
  return {
    action: 'refuse',
    message: `${testTitle ? `${testTitle}: ` : ''}the reference device is ${describeReference(existing)} and this run was on ${describeRunDevice(actual)}. Budgets and the reference device are written together, so nothing was changed. Capture on ${existing.name}, or pass --replace-reference to make ${spec.name} the reference device.`,
  };
}
