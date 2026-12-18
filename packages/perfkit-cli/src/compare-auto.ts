/**
 * Adaptive mode of `perfkit-cli compare` (`--alternations auto`): after every pair from `min` on, decide which metrics are settled and stop
 * when all the metrics the stop check waits for are. Pure functions over the samples collected so far; the launch loop is in compare-run.ts.
 *
 * - Decided = `regression` / `improvement` (the interval is on one side of 0, as in fixed mode) or proven `same` (the interval is inside
 *   ±its same margin, see `provenSame`).
 * - Every metric is its own early-stopping test: the pair that decides it locks its verdict (and the numbers behind it). Later pairs run for
 *   the metrics still open; their data for a locked metric is kept in `latest` and never changes the verdict.
 * - Peeking guard: checks before `max` use a 99.5% interval; the check at `max` (or the final look when everything is decided earlier) uses
 *   95%, and what is still undecided gets the ordinary fixed-mode verdict (`unclear`, or a `same` that was not proven).
 */
import { compareSides, type MeasureVerdict, type MetricVerdict, type SideSamples } from './compare.ts';
import { isInformational, type SameMargins } from './compare-settings.ts';
import type { MetricKey } from './metrics.ts';

export const INTERIM_CONFIDENCE = 0.995;
export const FINAL_CONFIDENCE = 0.95;

export type AutoConfig = {
  min: number;
  max: number;
  threshold: number;
  /** Per metric, the percent the interval must stay inside for `same` (default: from `threshold`, see `resolveSameMargins`). */
  sameMargins?: SameMargins;
  /** Metrics the stop check waits for; default all. The others are still reported (and still lock when decided). */
  waitFor?: readonly MetricKey[];
};
export type StopReason = 'all decided' | 'max reached';
/** Locked verdicts by `test › measure › metric`; lives for one compare. */
export type AutoState = { locked: Map<string, MetricVerdict> };
export type AutoStep = {
  /** Of the metrics the stop check waits for. */
  decided: number;
  total: number;
  stop: StopReason | null;
  /** Only when `stop` is set: every metric with its final verdict. */
  measures?: MeasureVerdict[];
  notes?: string[];
};

export const newAutoState = (): AutoState => ({ locked: new Map() });
const keyOf = (title: string, measure: string, metric: MetricKey) => `${title}\u0001${measure}\u0001${metric}`;

/** `regression`, `improvement`, or `same` (which is always proven). Informational metrics are never decided. */
export const isDecided = (v: MetricVerdict): boolean => v.verdict === 'regression' || v.verdict === 'improvement' || v.verdict === 'same';

/**
 * The look after `pairs` pairs (call it for pairs >= min). Before `max` it only counts: how many of the awaited metrics are decided (locking
 * the ones that just became so) and whether to stop. When it stops (all decided, or `max`) it also returns the final verdicts at 95%.
 */
export function autoStep(base: SideSamples, head: SideSamples, pairs: number, cfg: AutoConfig, state: AutoState): AutoStep {
  const waited = (k: MetricKey) => !isInformational(k) && (!cfg.waitFor || cfg.waitFor.includes(k));
  const lock = (key: string, v: MetricVerdict, confidence: number) => {
    const locked = { ...v, decidedAt: pairs, confidence };
    state.locked.set(key, locked);
    return locked;
  };
  if (pairs < cfg.max) {
    const fresh = compareSides(base, head, { threshold: cfg.threshold, sameMargins: cfg.sameMargins, alpha: 1 - INTERIM_CONFIDENCE, tail: false, skip: (t, m, k) => isInformational(k) || state.locked.has(keyOf(t, m, k)) });
    let open = 0;
    for (const m of fresh.measures)
      for (const v of m.metrics) {
        if (isDecided(v)) lock(keyOf(m.title, m.measure, v.metric), v, INTERIM_CONFIDENCE);
        else if (waited(v.metric)) open++;
      }
    const decided = [...state.locked.values()].filter((v) => waited(v.metric)).length;
    if (open) return { decided, total: decided + open, stop: null };
  }
  const full = compareSides(base, head, { threshold: cfg.threshold, sameMargins: cfg.sameMargins, alpha: 1 - FINAL_CONFIDENCE });
  const measures = full.measures.map((m) => ({
    ...m,
    metrics: m.metrics.map((v): MetricVerdict => {
      const key = keyOf(m.title, m.measure, v.metric);
      const locked = state.locked.get(key);
      if (locked) return { ...locked, latest: { samples: v.samples, p50: v.p50, p95: v.p95 } };
      if (isDecided(v)) return lock(key, v, FINAL_CONFIDENCE);
      return { ...v, decidedAt: null, confidence: FINAL_CONFIDENCE };
    }),
  }));
  const awaited = measures.flatMap((m) => m.metrics).filter((v) => waited(v.metric));
  const decided = awaited.filter((v) => v.decidedAt != null).length;
  return { decided, total: awaited.length, stop: pairs < cfg.max || decided === awaited.length ? 'all decided' : 'max reached', measures, notes: full.notes };
}
