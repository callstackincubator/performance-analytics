/**
 * `perfkit-cli compare`: the verdict of a base-vs-head benchmark. Pure functions over the samples of the two builds; the git/build/device
 * orchestration is in compare-run.ts.
 *
 * Data model: the same per-iteration metrics a run report holds (`PerfReport.runs[].measures[].iterations[].metrics`). Every app launch
 * of the ABAB schedule is one cluster of measured iterations; p50/p95 of a side pool all its clusters (as `crossRun.pooled` does in a
 * report). Deltas reuse history.ts's `statDelta`, the same number the HTML report shows against an earlier run.
 */
import { compareWarnings } from './device-meta.ts';
import { statDelta, type StatDelta } from './history.ts';
import { HIGHER_IS_BETTER, METRIC_KEYS, percentile, round, type MetricKey } from './metrics.ts';
import { METRIC_INFO, runsOf, type PerfReport } from './report.ts';
import { bootstrapDelta, flatten, type Clusters } from './stats.ts';

/** A metric is a regression when its p50 is more than this many percent worse (and the change is significant). */
export const DEFAULT_THRESHOLD_PCT = 5;
/** App launches per side. ABAB with 4 gives 8 launches: base, head, base, head, ... */
export const DEFAULT_ALTERNATIONS = 4;
export const MIN_ALTERNATIONS = 2;
/** Two-sided confidence level of the interval a verdict needs to clear zero. */
export const CONFIDENCE = 0.95;

/**
 * Smallest change that can count as a regression, in the metric's unit, whatever the percentage: 5% of a 3 ms display time or of a 0.4% CPU
 * reading is measurement noise on any device. A metric is flagged only when it clears both this and the percent threshold.
 */
export const MIN_ABS_DELTA: Record<MetricKey, number> = { initialDisplay: 10, fullDisplay: 10, cpu: 1, memory: 1, jank: 0.5, hitch: 1 };

export type MetricSamples = Partial<Record<MetricKey, Clusters>>;
/** Measured samples of one side: per test and measure, per metric, one cluster per launch. */
export type SideSamples = { title: string; measure: string; metrics: MetricSamples }[];

/** Appends the launches of one finished `perfkit-cli run` (its reports) to a side's samples. Iterations whose run phase failed are not measured. */
export function addLaunch(side: SideSamples, reports: readonly PerfReport[]): void {
  for (const r of reports) {
    for (const run of runsOf(r)) {
      for (const m of run.measures) {
        const its = m.iterations.filter((i) => i.phase === 'measured' && i.run.pass);
        let entry = side.find((e) => e.title === r.title && e.measure === m.name);
        if (!entry) side.push((entry = { title: r.title, measure: m.name, metrics: {} }));
        for (const k of METRIC_KEYS) {
          const v = its.map((i) => i.metrics[k]).filter((x): x is number => typeof x === 'number' && !Number.isNaN(x));
          if (v.length) (entry.metrics[k] ??= []).push(v);
        }
      }
    }
  }
}

export type Verdict = 'regression' | 'improvement' | 'same' | 'inconclusive' | 'n/a';

/** p50 or p95 of one metric on both sides: `base`/`head` values, their delta, and the bootstrap interval of the relative change (percent, absolute when base is 0). */
export type StatRow = {
  base: number | null;
  head: number | null;
  /** head - base. */
  delta: number | null;
  /** Relative change in percent; null when base is 0 or missing. */
  pct: number | null;
  change: StatDelta['verdict'];
  /** 95% interval of the change, in percent (`ciUnit` 'abs': in the metric's unit, when base is 0). Null with too few samples. */
  ci: { lo: number; hi: number } | null;
  ciUnit: 'pct' | 'abs';
  /** The interval excludes zero. Null when there is no interval. */
  significant: boolean | null;
};

export type MetricVerdict = {
  metric: MetricKey;
  unit: string;
  /** Measured values per side (iterations pooled over every launch) and launches. */
  samples: { base: number; head: number };
  p50: StatRow;
  p95: StatRow;
  /** Decided on the p50 row; p95 is shown beside it. */
  verdict: Verdict;
};

export type CompareOptions = {
  /** Percent worse in p50 that counts as a regression. */
  threshold?: number;
  /** Bootstrap seed (fixed: the same samples give the same verdict). */
  seed?: number;
};

const pct = (r: StatRow): number | null => r.pct;

function statRow(metric: MetricKey, base: Clusters, head: Clusters, p: number, seed: number): StatRow {
  const b = flatten(base);
  const h = flatten(head);
  const q = (v: number[]) => (v.length ? round(percentile(v, p), 1) : null);
  const d = statDelta(metric, q(h), q(b));
  const relative = d.prev !== 0;
  const ci = bootstrapDelta(base, head, p, { relative, seed });
  return {
    base: d.prev,
    head: d.cur,
    delta: d.delta,
    pct: d.pct,
    change: d.verdict,
    ci: ci ? { lo: round(ci.lo, 1), hi: round(ci.hi, 1) } : null,
    ciUnit: relative ? 'pct' : 'abs',
    significant: ci ? ci.lo > 0 || ci.hi < 0 : null,
  };
}

/** The p50 rule: past the percent threshold and the unit floor, in a direction, with an interval that excludes zero in that direction. */
export function classify(metric: MetricKey, row: StatRow, threshold: number): Verdict {
  if (row.delta === null || row.change === null) return 'n/a';
  const bigPct = pct(row) === null ? true : Math.abs(pct(row)!) > threshold;
  if (!bigPct || Math.abs(row.delta) < MIN_ABS_DELTA[metric] || row.change === 'same') return 'same';
  const worse = row.change === 'worse';
  const clear = row.ci !== null && (worse ? row.ci.lo > 0 : row.ci.hi < 0);
  return clear ? (worse ? 'regression' : 'improvement') : 'inconclusive';
}

export type MeasureVerdict = { title: string; measure: string; metrics: MetricVerdict[] };

/** Per metric of every measure both sides have: p50/p95 deltas, intervals and the verdict. Metrics neither side reported are left out. */
export function compareSides(base: SideSamples, head: SideSamples, opts: CompareOptions = {}): { measures: MeasureVerdict[]; notes: string[] } {
  const { threshold = DEFAULT_THRESHOLD_PCT, seed = 1 } = opts;
  const notes: string[] = [];
  const measures: MeasureVerdict[] = [];
  for (const h of head) {
    const b = base.find((x) => x.title === h.title && x.measure === h.measure);
    if (!b) {
      notes.push(`'${h.title}' › ${h.measure}: only the head build ran it, not compared`);
      continue;
    }
    const metrics: MetricVerdict[] = [];
    for (const k of METRIC_KEYS) {
      const bc = b.metrics[k];
      const hc = h.metrics[k];
      if (!bc && !hc) continue;
      if (!bc || !hc) {
        notes.push(`'${h.title}' › ${h.measure}: ${k} reported by the ${bc ? 'base' : 'head'} build only, not compared`);
        continue;
      }
      const p50 = statRow(k, bc, hc, 50, seed);
      const tail = HIGHER_IS_BETTER.includes(k) ? 5 : 95;
      metrics.push({ metric: k, unit: METRIC_INFO[k].unit, samples: { base: flatten(bc).length, head: flatten(hc).length }, p50, p95: statRow(k, bc, hc, tail, seed + 1), verdict: classify(k, p50, threshold) });
    }
    measures.push({ title: h.title, measure: h.measure, metrics });
  }
  for (const b of base) if (!head.some((h) => h.title === b.title && h.measure === b.measure)) notes.push(`'${b.title}' › ${b.measure}: only the base build ran it, not compared`);
  return { measures, notes };
}

export type CompareSummary = {
  schema: 1;
  /** `regression` when any metric regressed (exit code 1); else `ok`. `inconclusive` metrics are listed, they do not fail the compare. */
  verdict: 'regression' | 'ok';
  counts: Record<Verdict, number>;
  threshold: { pct: number; stat: 'p50'; confidence: number; minAbsDelta: typeof MIN_ABS_DELTA };
  base: { ref: string; sha: string };
  head: { ref: string; sha: string; dirty: boolean };
  platform: 'ios' | 'android';
  device?: string;
  /** Launches per side, interleaved base, head, base, head, ... */
  alternations: number;
  /** Conditions that differ between launches, and anything that weakens the comparison. */
  warnings: string[];
  measures: MeasureVerdict[];
};

export function summarize(measures: MeasureVerdict[]): { verdict: CompareSummary['verdict']; counts: CompareSummary['counts'] } {
  const counts: CompareSummary['counts'] = { regression: 0, improvement: 0, same: 0, inconclusive: 0, 'n/a': 0 };
  for (const m of measures) for (const x of m.metrics) counts[x.verdict]++;
  return { verdict: counts.regression ? 'regression' : 'ok', counts };
}

/** Warnings for launches of the two builds that ran under different conditions (device, battery saver, thermal status, CPU caps). */
export function conditionWarnings(launches: { label: string; reports: readonly PerfReport[] }[]): string[] {
  const rows = launches.flatMap((l) => l.reports.slice(0, 1).map((r) => ({ title: l.label, deviceMeta: runsOf(r)[0]?.deviceMeta ?? r.deviceMeta })));
  return compareWarnings(rows).map((w) => w.replace('reports differ in', 'the compared launches differ in'));
}

const signed = (n: number | null, d = 1) => (n === null ? 'n/a' : `${n > 0 ? '+' : ''}${round(n, d)}`);
const LABEL: Record<Verdict, string> = { regression: 'REGRESSION', improvement: 'improved', same: 'same', inconclusive: 'unclear', 'n/a': 'n/a' };

function statText(unit: string, s: StatRow, name: string): string {
  if (s.delta === null) return `${name} n/a`;
  const change = s.pct === null ? signed(s.delta, 2) + (unit ? ` ${unit}` : '') : `${signed(s.pct)}%`;
  const ci = s.ci ? `, 95% CI ${signed(s.ci.lo)}…${signed(s.ci.hi)}${s.ciUnit === 'pct' ? '%' : ` ${unit}`}` : '';
  return `${name} ${s.base} → ${s.head} ${unit} (${change}${ci})`;
}

/** One line per metric: `REGRESSION  <test> › <measure> › <metric>: p50 600 → 700 ms (+16.7%, 95% CI +9.0…+24.1%), p95 ...`. */
export function renderLines(measures: MeasureVerdict[]): string[] {
  const out: string[] = [];
  for (const m of measures) {
    for (const x of m.metrics) out.push(`${LABEL[x.verdict].padEnd(10)}  ${m.title} › ${m.measure} › ${x.metric}: ${statText(x.unit, x.p50, 'p50')}; ${statText(x.unit, x.p95, 'p95')}`);
  }
  return out;
}

export function renderSummaryLine(s: Pick<CompareSummary, 'counts' | 'base' | 'head' | 'alternations' | 'platform'>, samples?: { base: number; head: number }): string {
  const c = s.counts;
  const head = `${s.head.sha.slice(0, 9)}${s.head.dirty ? '+uncommitted' : ''}`;
  const parts = [`${c.regression} regression${c.regression === 1 ? '' : 's'}`, `${c.inconclusive} unclear`, `${c.improvement} improved`, `${c.same} same`];
  return `compare: ${parts.join(', ')} · base ${s.base.ref}@${s.base.sha.slice(0, 9)} vs head ${s.head.ref}@${head} · ${s.platform}, ${s.alternations} launches per side interleaved (ABAB)${samples ? `, ${samples.base}/${samples.head} measured iterations` : ''}`;
}

/** One note per selected test declaring `perf.runs(n)` with n > 1: compare launches each side `--runs 1`, so the declared runs do not apply. */
export function runsNotes(tests: readonly { title: string; runs?: number }[], alternations: number): string[] {
  return tests.filter((t) => (t.runs ?? 1) > 1).map((t) => `${t.title}: perf.runs(${t.runs}) ignored in compare; using --alternations ${alternations} (${alternations} launches per side)`);
}
