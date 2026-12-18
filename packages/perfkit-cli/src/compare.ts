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
import { isInformational } from './compare-settings.ts';
export { DEFAULT_ALTERNATIONS, INFORMATIONAL_METRICS, MIN_ALTERNATIONS } from './compare-settings.ts';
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

/** `same` is always proven (see `provenSame`); `informational` metrics are shown but never judged (INFORMATIONAL_METRICS). */
export type Verdict = 'regression' | 'improvement' | 'same' | 'inconclusive' | 'informational' | 'n/a';
/** The verdicts that are counted (and can fail the compare). */
export type CountedVerdict = Exclude<Verdict, 'informational'>;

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

/** One launch's p50 of a metric: `n` is the pair (1-based), `side` which build. */
export type LaunchValue = { side: 'base' | 'head'; n: number; p50: number };

export type MetricVerdict = {
  metric: MetricKey;
  unit: string;
  /** Measured values per side (iterations pooled over every launch) and launches. */
  samples: { base: number; head: number };
  p50: StatRow;
  p95: StatRow;
  /** Decided on the p50 row; p95 is shown beside it. */
  verdict: Verdict;
  /** p50 of this metric in each launch that measured it, in launch order (base, head, base, head, ...): the drift between launches. Absent in older summaries. */
  launches?: LaunchValue[];
  /** Auto mode: the pair after which the verdict was final and locked; null when still undecided at the maximum. Absent in fixed mode. */
  decidedAt?: number | null;
  /** Auto mode: confidence level of the intervals in this verdict (0.995 when decided before the maximum, else 0.95). */
  confidence?: number;
  /** Auto mode, locked verdicts only: the numbers with every pair that ran. Saved for reference, never used for the verdict. */
  latest?: { samples: { base: number; head: number }; p50: StatRow; p95: StatRow };
};

export type CompareOptions = {
  /** Percent worse in p50 that counts as a regression. */
  threshold?: number;
  /** Bootstrap seed (fixed: the same samples give the same verdict). */
  seed?: number;
  /** Two-sided error level of the intervals (default 0.05: 95%). */
  alpha?: number;
  /** Compute the p95 row (default true); false reuses the p50 row there, for looks that only need the verdict. */
  tail?: boolean;
  /** Leave out the metrics this returns true for (their verdict is locked and not recomputed). */
  skip?: (title: string, measure: string, metric: MetricKey) => boolean;
};

const pct = (r: StatRow): number | null => r.pct;

function statRow(metric: MetricKey, base: Clusters, head: Clusters, p: number, seed: number, alpha: number): StatRow {
  const b = flatten(base);
  const h = flatten(head);
  const q = (v: number[]) => (v.length ? round(percentile(v, p), 1) : null);
  const d = statDelta(metric, q(h), q(b));
  const relative = d.prev !== 0;
  const ci = bootstrapDelta(base, head, p, { relative, seed, alpha });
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

/**
 * The p50 rule. A change past the percent threshold and the unit floor, in a direction, with an interval that excludes zero in that direction,
 * is a regression / improvement. `same` means proven: the whole interval is inside ±threshold (or ±the unit floor for a change under it). A small
 * point change with a wide interval is `inconclusive`, like a big one whose interval includes zero.
 */
export function classify(metric: MetricKey, row: StatRow, threshold: number): Verdict {
  if (row.delta === null || row.change === null) return 'n/a';
  const bigPct = pct(row) === null ? true : Math.abs(pct(row)!) > threshold;
  const moved = bigPct && Math.abs(row.delta) >= MIN_ABS_DELTA[metric] && row.change !== 'same';
  if (moved) {
    const worse = row.change === 'worse';
    if (row.ci !== null && (worse ? row.ci.lo > 0 : row.ci.hi < 0)) return worse ? 'regression' : 'improvement';
    return 'inconclusive';
  }
  return provenSame(metric, row, threshold) ? 'same' : 'inconclusive';
}

/**
 * Proven `same`: the whole interval of the change is inside ±threshold percent, or, for a change under the metric's unit floor, inside
 * ±floor (the percent interval scaled by the base value, or already in the unit when the base is 0). Stricter than the fixed-mode `same`,
 * which only says the measured change was small.
 */
export function provenSame(metric: MetricKey, row: StatRow, threshold: number): boolean {
  if (!row.ci || row.delta === null) return false;
  const floor = MIN_ABS_DELTA[metric];
  const within = (lo: number, hi: number, limit: number) => lo >= -limit && hi <= limit;
  if (row.ciUnit === 'abs') return within(row.ci.lo, row.ci.hi, floor);
  if (within(row.ci.lo, row.ci.hi, threshold)) return true;
  const scale = Math.abs(row.base ?? 0) / 100;
  return Math.abs(row.delta) < floor && within(row.ci.lo * scale, row.ci.hi * scale, floor);
}

/** What one launch measured, for `attachLaunches`. */
export type LaunchSamples = { side: 'base' | 'head'; n: number; samples: SideSamples };

/** Sets `launches` on every metric: its p50 in each launch that measured it, in launch order. */
export function attachLaunches(measures: MeasureVerdict[], launches: readonly LaunchSamples[]): void {
  for (const m of measures) {
    for (const x of m.metrics) {
      x.launches = launches.flatMap((l) => {
        const c = l.samples.find((e) => e.title === m.title && e.measure === m.measure)?.metrics[x.metric]?.flat();
        return c?.length ? [{ side: l.side, n: l.n, p50: round(percentile(c, 50), 1) }] : [];
      });
    }
  }
}

export type MeasureVerdict = { title: string; measure: string; metrics: MetricVerdict[] };

/** Per metric of every measure both sides have: p50/p95 deltas, intervals and the verdict. Metrics neither side reported are left out. */
export function compareSides(base: SideSamples, head: SideSamples, opts: CompareOptions = {}): { measures: MeasureVerdict[]; notes: string[] } {
  const { threshold = DEFAULT_THRESHOLD_PCT, seed = 1, alpha = 0.05, skip, tail: withTail = true } = opts;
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
      if (skip?.(h.title, h.measure, k)) continue;
      if (!bc || !hc) {
        notes.push(`'${h.title}' › ${h.measure}: ${k} reported by the ${bc ? 'base' : 'head'} build only, not compared`);
        continue;
      }
      const p50 = statRow(k, bc, hc, 50, seed, alpha);
      const tail = HIGHER_IS_BETTER.includes(k) ? 5 : 95;
      metrics.push({ metric: k, unit: METRIC_INFO[k].unit, samples: { base: flatten(bc).length, head: flatten(hc).length }, p50, p95: withTail ? statRow(k, bc, hc, tail, seed + 1, alpha) : p50, verdict: isInformational(k) ? 'informational' : classify(k, p50, threshold) });
    }
    measures.push({ title: h.title, measure: h.measure, metrics });
  }
  for (const b of base) if (!head.some((h) => h.title === b.title && h.measure === b.measure)) notes.push(`'${b.title}' › ${b.measure}: only the base build ran it, not compared`);
  return { measures, notes };
}

/**
 * How a selected test ended (compare-launch.ts `testTracker`). `compared`: it measured everything on both builds, apart from single launches
 * it failed (left out, and listed in `warnings`); its metrics are in `measures`. `failed-on-head`: it failed most launches of the head build,
 * at least two, which fails the compare like a regression. `could-not-run`: it failed most launches of the base build, or both builds in
 * one pair, so there is nothing to compare it with; it does not fail the compare.
 */
export type TestStatus = 'compared' | 'failed-on-head' | 'could-not-run';
/** A launch a test failed in: the build, the launch's number on it, the error of its last attempt, and the log of that attempt. */
export type TestFailure = { side: 'base' | 'head'; n: number; error: string; log: string };
export type TestOutcome = { title: string; status: TestStatus; failures?: TestFailure[] };

/** The tests that failed on the head build only: each one fails the compare. */
export const failedOnHead = (s: { tests?: readonly TestOutcome[] }): TestOutcome[] => (s.tests ?? []).filter((t) => t.status === 'failed-on-head');

/** No verdict is possible: no test was compared, and none fails on the head build only (which would be a verdict of its own). */
export const nothingToJudge = (tests: readonly TestOutcome[]): boolean => tests.every((t) => t.status === 'could-not-run');

/** A failure that exits 2 (could not compare), as opposed to a verdict. `tests`: how each test ended, when the launches got that far. */
export class CompareError extends Error {
  readonly tests?: TestOutcome[];
  constructor(message: string, tests?: TestOutcome[]) {
    super(message);
    this.tests = tests;
  }
}

/** One of the two builds: a commit (`ref`, `sha`), or with `app` a built app given as a file (`ref` = its path, `sha` = SHA-256 of its contents). */
export type SideInfo = { ref: string; sha: string; app?: true };

/** `main @ 1a2b3c4d5`, or `base.apk (sha256 1a2b3c4d5)` for a built app. */
export const describeSide = (s: SideInfo): string => (s.app ? `${s.ref} (sha256 ${s.sha.slice(0, 9)})` : `${s.ref} @ ${s.sha.slice(0, 9)}`);

export type CompareSummary = {
  schema: 1;
  /** `regression` when any metric regressed or any test failed on the head build only (exit code 1); else `ok`. `inconclusive` metrics are listed, they do not fail the compare. */
  verdict: 'regression' | 'ok';
  counts: Record<CountedVerdict, number>;
  threshold: { pct: number; stat: 'p50'; confidence: number; minAbsDelta: typeof MIN_ABS_DELTA };
  base: SideInfo;
  head: SideInfo & { dirty: boolean };
  platform: 'ios' | 'android';
  device?: string;
  /** Launches per side that ran, interleaved base, head, base, head, ... */
  alternations: number;
  /** Auto mode (`--alternations auto`): the settings and why it stopped. Absent in fixed mode. */
  adaptive?: {
    min: number;
    max: number;
    /** The metrics the stop check waited for; 'all' by default. */
    waitFor: MetricKey[] | 'all';
    stop: 'all decided' | 'max reached';
    /** Confidence of the checks before `max`; the check at `max` uses `threshold.confidence`. */
    interimConfidence: number;
  };
  /** Measured iterations per side (all launches pooled), for the totals line. */
  iterations?: { base: number; head: number };
  /** Every launch in the order it ran, with its run report relative to the directory of compare.json. */
  launches?: { side: 'base' | 'head'; n: number; report: string }[];
  /** Launches with tests that did not measure everything; those tests were run again, and a failed attempt is never part of the numbers. Absent when there were none. */
  failedLaunches?: { side: 'base' | 'head'; n: number; problems: string[]; log: string }[];
  /** Conditions that differ between launches, and anything that weakens the comparison. */
  warnings: string[];
  /** Every selected test and how it ended; only `compared` tests are in `measures`. Absent in older summaries, where every test was compared. */
  tests?: TestOutcome[];
  measures: MeasureVerdict[];
};

/** `regression` when a metric regressed or a test failed on the head build only; `counts` counts metrics. */
export function summarize(measures: MeasureVerdict[], tests: readonly TestOutcome[] = []): { verdict: CompareSummary['verdict']; counts: CompareSummary['counts'] } {
  const counts: CompareSummary['counts'] = { regression: 0, improvement: 0, same: 0, inconclusive: 0, 'n/a': 0 };
  for (const m of measures) for (const x of m.metrics) if (x.verdict !== 'informational') counts[x.verdict]++;
  return { verdict: counts.regression || tests.some((t) => t.status === 'failed-on-head') ? 'regression' : 'ok', counts };
}

/** Warnings for launches of the two builds that ran under different conditions (device, battery saver, thermal status, CPU caps). */
export function conditionWarnings(launches: { label: string; reports: readonly PerfReport[] }[]): string[] {
  const rows = launches.flatMap((l) => l.reports.slice(0, 1).map((r) => ({ title: l.label, deviceMeta: runsOf(r)[0]?.deviceMeta ?? r.deviceMeta })));
  return compareWarnings(rows).map((w) => w.replace('reports differ in', 'the compared launches differ in'));
}

/**
 * One warning per side with launches whose tests failed: a build that fails more often may be the problem itself. A launch and its retries
 * share a number, so they are one entry.
 */
export function failedLaunchWarnings(failed: NonNullable<CompareSummary['failedLaunches']>): string[] {
  return (['base', 'head'] as const).flatMap((side) => {
    const launches = new Map<number, string[]>();
    for (const f of failed) if (f.side === side) launches.set(f.n, [...(launches.get(f.n) ?? []), f.problems.join('; ')]);
    if (!launches.size) return [];
    const list = [...launches].map(([n, attempts]) => `${side} #${n}${attemptsText(attempts)}`).join(', ');
    return [`${launches.size} ${side} ${launches.size === 1 ? 'launch' : 'launches'} had failed tests, not counted: ${list}`];
  });
}

/** A launch's attempts: the first one's problems, then how its retries went. */
function attemptsText([first, ...retries]: string[]): string {
  if (!retries.length) return ` (${first})`;
  if (retries.every((r) => r === first)) return `, also on ${retries.length === 1 ? 'retry' : `${retries.length} retries`} (${first})`;
  return ` (${first}) · ${retries.map((r) => `retry (${r})`).join(' · ')}`;
}

/**
 * Metrics that some launches of a measure reported and others did not: the verdict rests on fewer launches than the header says. A metric a whole
 * side never reported is `compareSides`' note.
 */
export function missingMetricWarnings(launches: readonly LaunchSamples[]): string[] {
  const measures = new Map<string, { label: string; rows: { side: 'base' | 'head'; n: number; metrics: MetricSamples }[] }>();
  for (const l of launches) {
    for (const s of l.samples) {
      const label = `'${s.title}' › ${s.measure}`;
      const entry = measures.get(label) ?? { label, rows: [] };
      entry.rows.push({ side: l.side, n: l.n, metrics: s.metrics });
      measures.set(label, entry);
    }
  }
  return [...measures.values()].flatMap(({ label, rows }) =>
    METRIC_KEYS.flatMap((k) => {
      const without = rows.filter((r) => !r.metrics[k]);
      const bothSidesHaveIt = (['base', 'head'] as const).every((side) => rows.some((r) => r.side === side && r.metrics[k]));
      return without.length && bothSidesHaveIt ? [`${label}: ${k} is missing from ${without.map((r) => `${r.side} #${r.n}`).join(', ')}; its verdict uses the other launches only`] : [];
    }),
  );
}

/** One note per selected test declaring `perf.runs(n)` with n > 1: compare launches each side `--runs 1`, so the declared runs do not apply. */
export function runsNotes(tests: readonly { title: string; runs?: number }[], alternations: number | { min: number; max: number }): string[] {
  const what = typeof alternations === 'number' ? `${alternations} (${alternations} launches per side)` : `auto (${alternations.min} to ${alternations.max} launches per side)`;
  return tests.filter((t) => (t.runs ?? 1) > 1).map((t) => `${t.title}: perf.runs(${t.runs}) ignored in compare; using --alternations ${what}`);
}
