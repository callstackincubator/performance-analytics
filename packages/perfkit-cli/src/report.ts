import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DeviceMeta } from './device-meta.ts';
import { compareWarnings, deviceLine, reportWarnings, runDeviceNotes } from './device-meta.ts';
import { recordRun, type PreviousRun } from './history.ts';
import { renderHtml } from './html.ts';
import { observerLine, type LabObserver } from './core/metrics/lab/observer.ts';
import { describeUnmocked, type UnmockedHit } from './core/metrics/lab/unmocked.ts';
import type { UnmockedPolicy } from './native/contract.ts';
import { breachOp, budgetOp, checkBudgets, crossRunAggregates, type Aggregate, type BudgetCheck, type Budgets, type Metrics, type MetricKey } from './metrics.ts';

export const REPORT_DIR = 'performance/reports';

export type StepRecord = {
  kind: 'act' | 'assert' | 'waitFor' | 'extract';
  instruction: string;
  ms: number;
  /** act only: replay cache outcome. `replayed` = 0 model calls. */
  source: 'cache-replay' | 'model' | 'cache-handoff' | 'live-judgment';
  modelCalls: number;
  cacheReason?: string;
};

export type PhaseRecord = { pass: boolean; ms: number; steps: StepRecord[]; error?: string };

export type IterationRecord = {
  n: number;
  phase: 'warmup' | 'measured';
  run: PhaseRecord;
  reset: PhaseRecord;
  ready: PhaseRecord | null;
  metrics: Metrics;
  /** Wall time the cpu figure covers: the two samples that bracket the run window, so it can exceed the run itself (1 Hz sampling). */
  windowMs?: number;
  /** CPU samples used for this iteration (the bracket, inclusive). */
  sampleCount?: number;
  /** Set when part of the window had no collector data (collector gap, late-sample timeout). The iteration still counts. */
  metricsGap?: string;
  /** What the display times run from (`launch`, `route`, `measure`), and why one is missing, if it is. iOS lab only. */
  displayStart?: 'launch' | 'route' | 'measure';
  displayNote?: string;
  /** Unmocked requests that started, or were in flight, inside this iteration's window: its numbers may include real network time (or a missing response). */
  unmocked?: UnmockedHit[];
};

export type MeasureRecord = {
  name: string;
  iterations: IterationRecord[];
  aggregate: Aggregate;
  budgets: BudgetCheck[];
};

export type MockRecord = {
  route: string;
  kind: string;
  input: string;
  file: string;
  hash: string;
  status: 'generated' | 'reused';
  generateMs: number;
  items: number;
};

/** One unmocked request of a run (blocked with 503, or passed through), as the app reported it. */
export type UnmockedRecord = {
  /** ISO wall-clock time the request started. */
  time: string;
  method: string;
  url: string;
  policy: UnmockedPolicy;
  /** ms in flight; absent when no end was reported (still in flight). */
  inFlightMs?: number;
  /** Started, or was in flight, inside a measured iteration's window. */
  inMeasuredWindow: boolean;
};

/** What the run did with requests no mock served (`perf.network({ unmocked })`) and every one it saw. */
export type NetworkRecord = {
  unmocked: UnmockedPolicy;
  requests: UnmockedRecord[];
  /** Measured iterations whose window one of the requests overlapped. */
  flaggedIterations: number;
};

/** The warnings a run's network record raises: one when an unmocked request touched a measured window. */
export function networkWarnings(n: NetworkRecord | undefined): string[] {
  if (!n?.flaggedIterations) return [];
  const inside = n.requests.filter((r) => r.inMeasuredWindow).length;
  const effect = n.requests.some((r) => r.inMeasuredWindow && r.policy === 'passthrough') ? 'the numbers may include real network time' : 'the app got a 503 instead of data, so the work measured is not the work you meant';
  return [`${inside} unmocked request${inside === 1 ? '' : 's'} started or ${inside === 1 ? 'was' : 'were'} in flight inside a measured window (${n.flaggedIterations} measured iteration${n.flaggedIterations === 1 ? '' : 's'}): ${effect}. Mock ${inside === 1 ? 'it' : 'them'} with perf.mock, or accept the noise.`];
}

/** One run of a test: a fresh app launch, its warmup + measured iterations. */
export type RunRecord = {
  /** 0-based. */
  run: number;
  startedAt: string;
  durationMs: number;
  status: 'passed' | 'failed';
  error?: string;
  deviceMeta?: DeviceMeta;
  setup: { steps: StepRecord[] };
  measures: MeasureRecord[];
};

/** A measure across all runs of a test: pooled = every measured sample of every run; median = median of the per-run p50/p95. */
export type CrossRunMeasure = {
  name: string;
  runs: number;
  pooled: Aggregate;
  median: Aggregate;
  budgets: { pooled: BudgetCheck[]; median: BudgetCheck[] };
};

export type PerfReport = {
  title: string;
  startedAt: string;
  durationMs: number;
  status: 'passed' | 'failed';
  error?: string;
  device: string;
  build: string;
  /** Where the metrics come from: `perfkit-lab` (cpu, memory, jank, hitch, initialDisplay, fullDisplay, on both platforms). */
  metricSources: string[];
  /** Platform of the target. */
  platform?: 'android' | 'ios';
  /** Device profile, state before/after the measured runs, and the perf.environment() outcome. Absent in older reports. */
  deviceMeta?: DeviceMeta;
  /** iOS lab only: the in-app sampler's interval, its calibrated CPU cost and the window widening measured in this run. */
  labObserver?: LabObserver;
  /** Unmocked requests of the latest run and what was done with them. Absent when the policy is `block` and there were none. */
  network?: NetworkRecord;
  /** The previous invocation of this test on this target, and what conditions changed since. Absent on a first run. */
  previousRun?: PreviousRun;
  iterations: { warmup: number; measured: number };
  setup: { steps: StepRecord[] };
  mocks: MockRecord[];
  measures: MeasureRecord[];
  /** Runs planned (`perf.runs(n)`, `--runs n`); absent in older reports = 1. */
  plannedRuns?: number;
  /** Every run so far, in order. `setup`, `measures`, `deviceMeta` above mirror the latest one. Absent in older reports. */
  runs?: RunRecord[];
  /** Present when more than one run has finished. */
  crossRun?: CrossRunMeasure[];
};

/** The runs of a report; an older (single-run) report is one run. */
export const runsOf = (r: PerfReport): RunRecord[] =>
  r.runs ?? [{ run: 0, startedAt: r.startedAt, durationMs: r.durationMs, status: r.status, error: r.error, deviceMeta: r.deviceMeta, setup: r.setup, measures: r.measures }];

/** Display value of a metric that may be missing. */
export const fmt = (v: number | null | undefined): string => (v === null || v === undefined ? 'n/a' : String(v));
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/** Names every report file of one `perfkit-cli run` (set by the CLI so parallel workers agree); a lone `e2e run` gets one per process. */
const processStamp = new Date().toISOString().slice(0, 19).replace(/:/g, '-');
const stampOf = () => process.env.PERFKIT_RUN_STAMP || processStamp;

/** Budget limits a measure was checked against, rebuilt from its checks (skipped ones included). */
function budgetsFrom(checks: BudgetCheck[]): Budgets {
  const out: Budgets = {};
  for (const b of checks) (out[b.metric] ??= {})[b.stat] = b.limit;
  return out;
}

/** Cross-run aggregates and budget checks (pooled and median) for the runs so far; undefined for a single run. */
export function summarizeRuns(runs: RunRecord[]): CrossRunMeasure[] | undefined {
  if (runs.length < 2) return undefined;
  const names = [...new Set(runs.flatMap((r) => r.measures.map((m) => m.name)))];
  return names.map((name) => {
    const ms = runs.flatMap((r) => r.measures.filter((m) => m.name === name));
    const samples = ms.flatMap((m) => m.iterations.filter((i) => i.phase === 'measured').map((i) => i.metrics));
    const { pooled, median } = crossRunAggregates(ms.map((m) => m.aggregate), samples);
    const limits = budgetsFrom(ms.flatMap((m) => m.budgets));
    return { name, runs: ms.length, pooled, median, budgets: { pooled: checkBudgets(pooled, limits), median: checkBudgets(median, limits) } };
  });
}

/** Budget failures across runs. Pooled gates the test; median-of-runs is shown beside it. */
export function crossRunFailures(cross: CrossRunMeasure[] | undefined): string[] {
  return (cross ?? []).flatMap((m) => m.budgets.pooled.filter((b) => !b.skipped && !b.pass).map((b) => `${m.name}: ${b.metric}.${b.stat} ${b.actual} ${breachOp(b.metric)} ${b.limit} (pooled over ${m.runs} runs)`));
}

/** Folds one finished run into the report of this invocation (`prev`), recomputing the cross-run summary. */
export function mergeRun(prev: PerfReport | undefined, cur: PerfReport, run: number, planned: number): PerfReport {
  const rec: RunRecord = { run, startedAt: cur.startedAt, durationMs: cur.durationMs, status: cur.status, error: cur.error, deviceMeta: cur.deviceMeta, setup: cur.setup, measures: cur.measures };
  const runs = [...(prev ? runsOf(prev) : []).filter((x) => x.run !== run), rec].sort((a, b) => a.run - b.run);
  const crossRun = summarizeRuns(runs);
  const budgetFail = crossRunFailures(crossRun);
  const failed = runs.filter((x) => x.status === 'failed');
  const error = failed[0]?.error ?? (budgetFail.length ? `budgets: ${budgetFail.join('; ')}` : undefined);
  return {
    ...cur,
    startedAt: runs[0].startedAt,
    durationMs: runs.reduce((n, x) => n + x.durationMs, 0),
    status: failed.length || budgetFail.length ? 'failed' : 'passed',
    ...(error ? { error } : {}),
    plannedRuns: planned,
    runs,
    ...(crossRun ? { crossRun } : {}),
  };
}

/** The newest report per test title (every `perfkit-cli run` keeps its own timestamped file; the report shows the latest). */
export function latestPerTitle(all: PerfReport[]): PerfReport[] {
  const by = new Map<string, PerfReport>();
  for (const r of all) {
    const cur = by.get(r.title);
    if (!cur || r.startedAt >= cur.startedAt) by.set(r.title, r);
  }
  return [...by.values()].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}

/**
 * Writes `<slug>-<timestamp>.json` (never replacing an earlier invocation's file) and refreshes report.md / index.html.
 * `run`/`planned` (0-based / total) add this run to the file this invocation already started for the test. Returns the merged report.
 */
export function writeReport(root: string, report: PerfReport, opts: { run?: number; planned?: number; stamp?: string } = {}): PerfReport {
  const dir = join(root, REPORT_DIR);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${slug(report.title)}-${opts.stamp ?? stampOf()}.json`);
  let prev: PerfReport | undefined;
  try {
    prev = JSON.parse(readFileSync(file, 'utf8')) as PerfReport;
  } catch {}
  const stamp = opts.stamp ?? stampOf();
  let merged = mergeRun(prev, report, opts.run ?? 0, opts.planned ?? 1);
  // keyed by platform, not device name: a run on another device must compare with the last one, so the device change is flagged
  const historyTarget = report.platform ?? report.deviceMeta?.profile?.platform ?? report.device;
  const previousRun = recordRun(dir, { title: report.title, target: historyTarget, stamp, startedAt: merged.startedAt, status: merged.status, deviceMeta: report.deviceMeta });
  if (previousRun) merged = { ...merged, previousRun };
  writeFileSync(file, JSON.stringify(merged, null, 2) + '\n');
  const all = latestPerTitle(
    readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')) as PerfReport),
  );
  writeFileSync(join(dir, 'report.md'), renderMarkdown(all));
  writeFileSync(join(dir, 'index.html'), renderHtml(all));
  writeFileSync(join(dir, '.gitignore'), '*\n');
  return merged;
}

const src = (s: StepRecord) =>
  s.kind !== 'act' ? `${s.kind}: live (never cached)` : s.source === 'cache-replay' ? 'CACHE HIT' : s.source === 'cache-handoff' ? `cache hand-off (${s.cacheReason ?? '?'}), ${s.modelCalls} model calls` : `MODEL CALL x${s.modelCalls}${s.cacheReason ? ` (${s.cacheReason})` : ''}`;

const phaseCell = (p: PhaseRecord | null) =>
  p === null ? '-' : `${p.pass ? 'pass' : 'FAIL'} ${p.ms}ms${p.steps.map((s) => ` [${s.instruction.slice(0, 28)}: ${src(s)}]`).join('')}`;

export function renderMarkdown(reports: PerfReport[]): string {
  const out: string[] = ['# Perf report', '', ...compareWarnings(reports).map((w) => `> **warning:** ${w}`), ...(compareWarnings(reports).length ? [''] : []), '> CPU, memory, jank and hitch are measured on the device (cpu = % of one core, memory = peak MB, jank = % of frames that missed their deadline and hitch = ms lost to those misses per second; iOS needs 18+). initialDisplay and fullDisplay are read from events the app reports in the same window (ms; n/a where the app reported none). Machinery columns (cache, mocks, reset/ready) are real.', ''];
  for (const r of reports) {
    out.push(`## ${r.title} — ${r.status.toUpperCase()}`, '');
    out.push(`device: ${r.device} · build: ${r.build} · iterations: ${r.iterations.warmup} warmup + ${r.iterations.measured} measured · ${(r.durationMs / 1000).toFixed(1)}s`, `sources: ${(r.metricSources ?? []).join(', ') || 'none'}`, '');
    const dl = deviceLine(r.deviceMeta);
    const warns = [...reportWarnings(r.deviceMeta), ...(r.previousRun?.warnings ?? [])];
    out.push(...networkMd(r.network));
    if (r.labObserver) out.push(`observer: ${observerLine(r.labObserver)}`, '');
    if (dl) out.push(`conditions: ${dl}`, '', ...warns.map((w) => `> **warning:** ${w}`), ...(warns.length ? [''] : []));
    if (r.error) out.push(`error: \`${r.error}\``, '');
    out.push('### Mocks', '', '| route | kind | input | fixture file | hash | status | items |', '|---|---|---|---|---|---|---|');
    for (const m of r.mocks) {
      out.push(`| ${m.route} | ${m.kind} | ${m.input.slice(0, 50)} | ${m.file} | ${m.hash.slice(0, 10)} | ${m.status === 'generated' ? `GENERATED (${(m.generateMs / 1000).toFixed(1)}s)` : 'reused'} | ${m.items} |`);
    }
    const runs = runsOf(r);
    const multi = runs.length > 1;
    for (const run of runs) {
      if (multi) out.push('', `### Run ${run.run + 1}/${r.plannedRuns ?? runs.length} — ${run.status.toUpperCase()}`, '', `${run.startedAt} · ${(run.durationMs / 1000).toFixed(1)}s`, ...(run.error ? ['', `error: \`${run.error}\``] : []));
      mdRun(out, r, run, multi ? '####' : '###');
    }
    if (r.crossRun?.length) {
      out.push('', `### Across ${runs.length} runs`, '', '> pooled = p50/p95 over every measured iteration of every run; median of runs = median of the per-run p50 / p95.');
      for (const cm of r.crossRun) {
        const keys = Object.keys(cm.pooled) as MetricKey[];
        const cell = (a: Aggregate, k: MetricKey, s: 'p50' | 'p95') => fmt(a[k][s]);
        out.push('', `#### measure \`${cm.name}\``, '', '| metric | pooled p50 | pooled p95 | median-of-runs p50 | median-of-runs p95 |', '|---|---|---|---|---|', ...keys.map((k) => `| ${k} | ${cell(cm.pooled, k, 'p50')} | ${cell(cm.pooled, k, 'p95')} | ${cell(cm.median, k, 'p50')} | ${cell(cm.median, k, 'p95')} |`));
        for (const [label, bs] of [['pooled', cm.budgets.pooled], ['median of runs', cm.budgets.median]] as const) {
          if (bs.length) out.push('', ...bs.map((b) => `- budget (${label}) ${b.metric}.${b.stat} ${budgetOp(b.metric)} ${b.limit}: actual ${fmt(b.actual)} → ${b.skipped ? `SKIPPED (${b.skipped})` : b.pass ? 'PASS' : 'FAIL'}`));
        }
      }
    }
    out.push('');
  }
  return out.join('\n');
}

function networkMd(n: NetworkRecord | undefined): string[] {
  if (!n) return [];
  const lines = [`network: unmocked requests are ${n.unmocked === 'passthrough' ? 'passed through to the real network' : 'blocked (503)'}`, ''];
  for (const w of networkWarnings(n)) lines.push(`> **warning:** ${w}`, '');
  if (n.requests.length) {
    lines.push('| time | request | policy | in flight | in a measured window |', '|---|---|---|---|---|');
    for (const q of n.requests) lines.push(`| ${q.time} | ${q.method} ${q.url} | ${q.policy} | ${q.inFlightMs === undefined ? 'still in flight' : `${q.inFlightMs} ms`} | ${q.inMeasuredWindow ? 'YES' : 'no'} |`);
    lines.push('');
  }
  return lines;
}

function mdRun(out: string[], r: PerfReport, run: RunRecord, h: string): void {
  {
    const notes = runDeviceNotes(run.deviceMeta);
    if (notes.length) out.push('', `${h} Device state`, '', ...notes.map((n) => `- ${n}`));
    if (run.setup.steps.length) {
      out.push('', `${h} Setup steps (run once)`, '', ...run.setup.steps.map((s) => `- ${s.kind} "${s.instruction}" ${s.ms}ms — ${src(s)}`));
    }
    for (const m of run.measures) {
      out.push('', `${h} measure \`${m.name}\``, '', '| # | phase | run | reset | ready | initialDisplay | fullDisplay | cpu% | memMB | jank% | hitch ms/s | window ms | samples |', '|---|---|---|---|---|---|---|---|---|---|---|---|---|');
      for (const it of m.iterations) {
        out.push(`| ${it.n} | ${it.phase} | ${phaseCell(it.run)} | ${phaseCell(it.reset)} | ${phaseCell(it.ready)} | ${fmt(it.metrics.initialDisplay)} | ${fmt(it.metrics.fullDisplay)} | ${fmt(it.metrics.cpu)} | ${fmt(it.metrics.memory)} | ${fmt(it.metrics.jank)} | ${fmt(it.metrics.hitch)} | ${fmt(it.windowMs)} | ${fmt(it.sampleCount)}${it.metricsGap ? ` GAP: ${it.metricsGap}` : ''}${it.displayNote ? ` DISPLAY: ${it.displayNote}` : ''}${it.unmocked?.length ? ` UNMOCKED: ${it.unmocked.map(describeUnmocked).join('; ')}` : ''} |`);
      }
      out.push('', '| metric (measured only) | p50 | p95 |', '|---|---|---|', ...Object.entries(m.aggregate ?? {}).map(([k, v]) => `| ${k} | ${fmt(v.p50)} | ${fmt(v.p95)} |`));
      if (m.budgets.length) out.push('', ...m.budgets.map((b) => `- budget ${b.metric}.${b.stat} ${budgetOp(b.metric)} ${b.limit}: actual ${fmt(b.actual)} → ${b.skipped ? `SKIPPED (${b.skipped})` : b.pass ? 'PASS' : 'FAIL'}`));
    }
  }
}
