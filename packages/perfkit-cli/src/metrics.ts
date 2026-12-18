/**
 * `cpu` (% of one core), `cpuTime` (ms of CPU, app start tests only), `memory` (peak MB), `jank` and `hitch` are measured, all from the perfkit-sdk lab stream (both platforms).
 * `jank` = % of frames in the window that missed their deadline, `hitch` = time lost to them (ms per second); null when the app reported
 * no frames (iOS < 18, an SDK without them). There is no `fps`: it was dropped in the 0.1 decision, budget on jank. `initialDisplay`/`fullDisplay` (ms)
 * come from the app's paint events (`perf.display`) and are null when the app reported none.
 */
export type Metrics = { initialDisplay: number | null; fullDisplay: number | null; cpu: number | null; cpuTime: number | null; memory: number | null; jank: number | null; hitch: number | null };
export const METRIC_KEYS = ['initialDisplay', 'fullDisplay', 'cpu', 'cpuTime', 'memory', 'jank', 'hitch'] as const;
export type MetricKey = (typeof METRIC_KEYS)[number];

export const round = (n: number, d = 0) => Math.round(n * 10 ** d) / 10 ** d;

/** Nearest-rank percentile. */
export function percentile(values: number[], p: number): number {
  if (!values.length) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
}

export type Budgets = Partial<Record<MetricKey, { p50?: number; p95?: number }>>;

export type Aggregate = Record<MetricKey, { p50: number | null; p95: number | null }>;

/** Metrics where higher is better: a budget is a floor, and `p95` is the worst-5% tail (the 5th percentile). None today (fps was dropped). */
export const HIGHER_IS_BETTER: readonly MetricKey[] = [];

/** p50/p95 over the non-null values (nearest rank, no trimming); a metric with no values gets nulls. For HIGHER_IS_BETTER metrics `p95` is the 5th percentile, so p95 is always the bad tail. */
export function aggregate(samples: Metrics[]): Aggregate {
  const out = {} as Aggregate;
  for (const k of METRIC_KEYS) {
    const v = samples.map((s) => s[k]).filter((x): x is number => x !== null && x !== undefined && !Number.isNaN(x));
    const tail = HIGHER_IS_BETTER.includes(k) ? 5 : 95;
    out[k] = v.length ? { p50: round(percentile(v, 50), 1), p95: round(percentile(v, tail), 1) } : { p50: null, p95: null };
  }
  return out;
}

/**
 * Cross-run aggregates of one measure: `pooled` = p50/p95 over every measured sample of every run;
 * `median` = the median of the per-run p50s and of the per-run p95s. Runs where a metric has no value are ignored for it.
 */
export function crossRunAggregates(perRun: Aggregate[], samples: Metrics[]): { pooled: Aggregate; median: Aggregate } {
  const median = {} as Aggregate;
  for (const k of METRIC_KEYS) {
    const pick = (stat: 'p50' | 'p95') => perRun.map((a) => a?.[k]?.[stat]).filter((x): x is number => x !== null && x !== undefined && !Number.isNaN(x));
    const p50 = pick('p50');
    const p95 = pick('p95');
    median[k] = { p50: p50.length ? round(percentile(p50, 50), 1) : null, p95: p95.length ? round(percentile(p95, 50), 1) : null };
  }
  return { pooled: aggregate(samples), median };
}

/** `skipped` = the metric has no value (e.g. a jank budget when the app reported no frames): warned about, never failed. */
export type BudgetCheck = { metric: MetricKey; stat: 'p50' | 'p95'; limit: number; actual: number | null; pass: boolean; skipped?: string; /** Why this budget did not count (the run was not on the reference device): neither pass nor fail. `pass` is true only so nothing counts it as a failure; read this first. */ notEnforced?: string };

/** `notEnforced`: the reason budgets do not count on this run (not the reference device); each check still carries the measured value and limit. */
export function checkBudgets(agg: Aggregate, budgets: Budgets = {}, notEnforced?: string): BudgetCheck[] {
  const out: BudgetCheck[] = [];
  for (const [metric, limits] of Object.entries(budgets) as [MetricKey, { p50?: number; p95?: number }][]) {
    for (const stat of ['p50', 'p95'] as const) {
      const limit = limits[stat];
      if (limit === undefined) continue;
      const actual = agg[metric]?.[stat] ?? null;
      if (actual === null) {
        const why =
          metric === 'jank' || metric === 'hitch' ? `no frames reported in the measured windows (${metric} needs a lab-mode perfkit-sdk build, and iOS 18+ on iOS)`
          : `no ${metric} samples in the measured windows`;
        out.push({ metric, stat, limit, actual: null, pass: true, skipped: why });
      } else if (notEnforced) out.push({ metric, stat, limit, actual, pass: true, notEnforced });
      else out.push({ metric, stat, limit, actual, pass: HIGHER_IS_BETTER.includes(metric) ? actual >= limit : actual <= limit });
    }
  }
  return out;
}

/** The comparison a budget on `metric` uses, for labels: `>=` for HIGHER_IS_BETTER metrics, `<=` otherwise. */
/** How a failed budget reads: `actual > limit` for a ceiling, `actual < limit` for the fps floor. */
export const breachOp = (metric: MetricKey): '>' | '<' => (HIGHER_IS_BETTER.includes(metric) ? '<' : '>');
export const budgetOp = (metric: MetricKey): '<=' | '>=' => (HIGHER_IS_BETTER.includes(metric) ? '>=' : '<=');
