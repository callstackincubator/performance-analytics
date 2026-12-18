import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DeviceMeta } from './device-meta.ts';
import type { ReferenceSpec, RunDevice } from './reference-device.ts';
import { compareWarnings, deviceLine, reportWarnings, runDeviceNotes } from './device-meta.ts';
import { compareNotes, compareRuns, defaultCompare, earlierRuns, fmtDelta, readSnapshots, recordRun, snapshotOf, targetOf, type PreviousRun, type RunSnapshot } from './history.ts';
import { renderHtml } from './html.ts';
import { observerLine, type LabObserver } from './core/metrics/lab/observer.ts';
import { describeUnmocked, type UnmockedHit } from './core/metrics/lab/unmocked.ts';
import type { UnmockedPolicy } from './native/contract.ts';
import { breachOp, budgetOp, checkBudgets, crossRunAggregates, type Aggregate, type BudgetCheck, type Budgets, type Metrics, type MetricKey } from './metrics.ts';

export const REPORT_DIR = 'performance/reports';
/** Where a run's reports go: `PERFKIT_REPORT_DIR` (absolute; `perfkit-cli compare` gives every launch its own) else `<root>/performance/reports`. */
export const reportDir = (root: string, env: NodeJS.ProcessEnv = process.env): string => env.PERFKIT_REPORT_DIR || join(root, REPORT_DIR);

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
  /** Iterations this measure was asked for (`perf.iterations`, or its own); fewer in `iterations` = it was cut short. Absent in older reports. */
  planned?: { warmup: number; measured: number };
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
  /** Declared mocks that served no request during the run (a route that never matches: wrong origin, path or alias). Absent when the build does not report. */
  unservedMocks?: string[];
};

/** The warnings a run's network record raises: one when an unmocked request touched a measured window. */
export function networkWarnings(n: NetworkRecord | undefined): string[] {
  const out: string[] = [];
  if (n?.unservedMocks?.length) {
    const u = n.unservedMocks;
    out.push(`${u.length} declared mock${u.length === 1 ? '' : 's'} served no request during the run: ${u.join(', ')}. ${u.length === 1 ? 'It' : 'They'} may never match: check the origin in the app's mocking file (an empty API_BASE matches nothing), the route's path and its alias.`);
  }
  return [...out, ...flaggedWarnings(n)];
}

function flaggedWarnings(n: NetworkRecord | undefined): string[] {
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

/** The reference device `perf.device` named, compared with the device that ran. */
export type ReferenceRecord = {
  device: ReferenceSpec;
  /** False: this run was not on the reference device, so its budgets are `not enforced`. */
  enforced: boolean;
  /** One line for people: "reference device Pixel 8, ran on Pixel 6: budgets not enforced". */
  message: string;
  /** Notes that leave budgets enforced (same model, other OS version). */
  warnings: string[];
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
  /** The device this run happened on (platform, simulator/emulator/physical, name, model, id, OS). Absent in older reports. */
  runDevice?: RunDevice;
  /** `perf.device`: the reference device and whether budgets were enforced on this run's device. Absent when the test names no reference device (budgets always enforced). */
  reference?: ReferenceRecord;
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

const BUDGET_ERROR = 'budgets: ';
/** The `error` of a report whose only failure is breached budgets. */
export const budgetError = (failures: readonly string[]): string => `${BUDGET_ERROR}${failures.join('; ')}`;
/** Why a run did not measure properly; undefined when it did, breached budgets included (they judge the numbers, not the run). */
export const measurementError = (r: Pick<PerfReport, 'status' | 'error'>): string | undefined =>
  r.status === 'failed' && !r.error?.startsWith(BUDGET_ERROR) ? (r.error ?? 'failed without an error message') : undefined;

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
    const checks = ms.flatMap((m) => m.budgets);
    const limits = budgetsFrom(checks);
    const notEnforced = checks.find((b) => b.notEnforced)?.notEnforced;
    return { name, runs: ms.length, pooled, median, budgets: { pooled: checkBudgets(pooled, limits, notEnforced), median: checkBudgets(median, limits, notEnforced) } };
  });
}

/** Budget failures across runs. Pooled gates the test; median-of-runs is shown beside it. */
export function crossRunFailures(cross: CrossRunMeasure[] | undefined): string[] {
  return (cross ?? []).flatMap((m) => m.budgets.pooled.filter((b) => !b.skipped && !b.notEnforced && !b.pass).map((b) => `${m.name}: ${b.metric}.${b.stat} ${b.actual} ${breachOp(b.metric)} ${b.limit} (pooled over ${m.runs} runs)`));
}

/** Folds one finished run into the report of this invocation (`prev`), recomputing the cross-run summary. */
export function mergeRun(prev: PerfReport | undefined, cur: PerfReport, run: number, planned: number): PerfReport {
  const rec: RunRecord = { run, startedAt: cur.startedAt, durationMs: cur.durationMs, status: cur.status, error: cur.error, deviceMeta: cur.deviceMeta, setup: cur.setup, measures: cur.measures };
  const runs = [...(prev ? runsOf(prev) : []).filter((x) => x.run !== run), rec].sort((a, b) => a.run - b.run);
  const crossRun = summarizeRuns(runs);
  const budgetFail = crossRunFailures(crossRun);
  const failed = runs.filter((x) => x.status === 'failed');
  const error = failed[0]?.error ?? (budgetFail.length ? budgetError(budgetFail) : undefined);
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
  const dir = reportDir(root);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${slug(report.title)}-${opts.stamp ?? stampOf()}.json`);
  let prev: PerfReport | undefined;
  try {
    prev = JSON.parse(readFileSync(file, 'utf8')) as PerfReport;
  } catch {}
  const stamp = opts.stamp ?? stampOf();
  let merged = mergeRun(prev, report, opts.run ?? 0, opts.planned ?? 1);
  // keyed by platform, not device name: a run on another device must compare with the last one, so the device change is flagged
  const historyTarget = targetOf(report);
  const previousRun = recordRun(dir, { title: report.title, target: historyTarget, stamp, startedAt: merged.startedAt, status: merged.status, deviceMeta: report.deviceMeta });
  if (previousRun) merged = { ...merged, previousRun };
  writeFileSync(file, JSON.stringify(merged, null, 2) + '\n');
  writeReportFiles(dir);
  return merged;
}

/** Rewrites report.md and index.html from the JSON files in a reports directory (`perfkit-cli report`). Returns the number of tests shown. */
export function writeReportFiles(dir: string): number {
  const reports = latestPerTitle(readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')) as PerfReport));
  const history = readSnapshots(dir);
  writeFileSync(join(dir, 'report.md'), renderMarkdown(reports, history));
  writeFileSync(join(dir, 'index.html'), renderHtml(reports, history));
  writeFileSync(join(dir, '.gitignore'), '*\n');
  return reports.length;
}

const src = (s: StepRecord) =>
  s.kind !== 'act' ? `${s.kind}: live (never cached)` : s.source === 'cache-replay' ? 'CACHE HIT' : s.source === 'cache-handoff' ? `cache hand-off (${s.cacheReason ?? '?'}), ${s.modelCalls} model calls` : `MODEL CALL x${s.modelCalls}${s.cacheReason ? ` (${s.cacheReason})` : ''}`;

const phaseCell = (p: PhaseRecord | null) =>
  p === null ? '-' : `${p.pass ? 'pass' : 'FAIL'} ${p.ms}ms${p.steps.map((s) => ` [${s.instruction.slice(0, 28)}: ${src(s)}]`).join('')}`;

/** Unit and one-line definition of each metric, stated once per report (legend in the Markdown, tooltips in the HTML). */
export const METRIC_INFO: Record<MetricKey, { unit: string; def: string }> = {
  initialDisplay: { unit: 'ms', def: "time to the first screen, from the app's own paint events (n/a where the app reported none)" },
  fullDisplay: { unit: 'ms', def: "time until the screen is fully drawn, from the app's own paint events (n/a where the app reported none)" },
  cpu: { unit: '%', def: '% of one core over the samples bracketing the run' },
  cpuTime: { unit: 'ms', def: 'CPU time the app used from its start (app start tests only); judged there instead of cpu, which falls as a start gets longer' },
  memory: { unit: 'MB', def: 'peak memory' },
  jank: { unit: '%', def: '% of frames that missed their deadline (iOS needs 18+)' },
  hitch: { unit: 'ms/s', def: 'ms lost to missed frames per second' },
};

export const LEGEND = 'Measured on the device: ' + (Object.keys(METRIC_INFO) as MetricKey[]).map((k) => `${k} (${METRIC_INFO[k].unit}) = ${METRIC_INFO[k].def}`).join('; ') + '. p50/p95 cover measured iterations only (warmup excluded).';

/** Reference-device lines of a report: [text, isWarning]. Empty when the test names no reference device. */
export function referenceNotes(r: PerfReport): { text: string; warn: boolean }[] {
  const x = r.reference;
  if (!x) return [];
  return [{ text: x.message, warn: !x.enforced }, ...x.warnings.map((text) => ({ text, warn: true }))];
}

export const planLine = (r: PerfReport) => `${r.device} · ${r.build} · ${r.iterations.warmup} warmup + ${r.iterations.measured} measured · ${(r.durationMs / 1000).toFixed(1)}s · ${r.startedAt.slice(0, 16).replace('T', ' ')}`;

/** p50/p95 per metric with the budget (verdict and limit) beside each, so a measure is one table. */
function metricsMd(out: string[], agg: Aggregate | undefined, budgets: BudgetCheck[], lead: string): void {
  const cell = (k: MetricKey, stat: 'p50' | 'p95') => {
    const v = fmt(agg?.[k]?.[stat]);
    const b = budgets.find((x) => x.metric === k && x.stat === stat);
    return b ? `${v} ${b.skipped ? `skipped (${b.skipped})` : b.notEnforced ? 'not enforced' : b.pass ? '✓' : '✗'} ${budgetOp(k)} ${b.limit}` : v;
  };
  out.push(lead, '| metric | p50 | p95 |', '|---|---|---|', ...Object.keys(agg ?? {}).map((k) => `| ${k} (${METRIC_INFO[k as MetricKey]?.unit ?? ''}) | ${cell(k as MetricKey, 'p50')} | ${cell(k as MetricKey, 'p95')} |`));
}

/** Latest run against the previous one: a small table of p50/p95 and deltas per measure. */
function compareMd(out: string[], r: PerfReport, history: RunSnapshot[]): void {
  const cur = snapshotOf('', r);
  const prev = defaultCompare(cur, earlierRuns(cur, history));
  if (!prev) return;
  const notes = compareNotes(cur, prev);
  out.push('', `### Compared with the previous run (${prev.file}, ${prev.startedAt.slice(0, 16).replace('T', ' ')}${notes.length ? ` — ${notes.join(', ')}` : ''})`);
  for (const m of compareRuns(cur, prev)) {
    out.push('', `\`${m.name}\``, '', '| metric | p50 now | p50 before | Δ | p95 now | p95 before | Δ |', '|---|---|---|---|---|---|---|', ...m.rows.map((x) => `| ${x.metric} | ${fmt(x.p50.cur)} | ${fmt(x.p50.prev)} | ${fmtDelta(x.p50)} | ${fmt(x.p95.cur)} | ${fmt(x.p95.prev)} | ${fmtDelta(x.p95)} |`));
  }
}

export function renderMarkdown(reports: PerfReport[], history: RunSnapshot[] = []): string {
  const cw = compareWarnings(reports);
  const out: string[] = ['# Perf report', '', ...cw.map((w) => `> **warning:** ${w}`), ...(cw.length ? [''] : []), `> ${LEGEND}`, ''];
  for (const r of reports) {
    out.push(`## ${r.title} — ${r.status.toUpperCase()}`, '', planLine(r) + (r.metricSources?.length ? ` · sources: ${r.metricSources.join(', ')}` : ''), '');
    const dl = deviceLine(r.deviceMeta);
    const warns = [...referenceNotes(r).filter((n) => n.warn).map((n) => n.text), ...reportWarnings(r.deviceMeta), ...(r.previousRun?.warnings ?? [])];
    if (r.error) out.push(`error: \`${r.error}\``, '');
    out.push(...warns.map((w) => `> **warning:** ${w}`), ...(warns.length ? [''] : []));
    out.push(...networkMd(r.network));
    if (r.labObserver) out.push(`observer: ${observerLine(r.labObserver)}`, '');
    if (dl) out.push(`conditions: ${dl}`, '');
    if (r.mocks.length) {
      out.push('### Mocks', '', '| route | kind | input | fixture file | hash | status | items |', '|---|---|---|---|---|---|---|');
      for (const m of r.mocks) {
        out.push(`| ${m.route} | ${m.kind} | ${m.input.slice(0, 50)} | ${m.file} | ${m.hash.slice(0, 10)} | ${m.status === 'generated' ? `GENERATED (${(m.generateMs / 1000).toFixed(1)}s)` : 'reused'} | ${m.items} |`);
      }
    } else out.push('Mocks: none');
    const runs = runsOf(r);
    const multi = runs.length > 1;
    if (r.crossRun?.length) {
      out.push('', `### Across ${runs.length} runs`);
      for (const cm of r.crossRun) {
        metricsMd(out, cm.pooled, cm.budgets.pooled, `\n\`${cm.name}\` pooled over every measured iteration of every run (budgets gate this):\n`);
        metricsMd(out, cm.median, cm.budgets.median, '\nMedian of the per-run p50 / p95:\n');
      }
    }
    for (const run of runs) {
      if (multi) out.push('', `### Run ${run.run + 1}/${r.plannedRuns ?? runs.length} — ${run.status.toUpperCase()}`, '', `${run.startedAt} · ${(run.durationMs / 1000).toFixed(1)}s`, ...(run.error ? ['', `error: \`${run.error}\``] : []));
      mdRun(out, run, multi ? '####' : '###');
    }
    compareMd(out, r, history);
    out.push('');
  }
  return out.join('\n');
}

function networkMd(n: NetworkRecord | undefined): string[] {
  if (!n) return [];
  const lines = [`unmocked requests: ${n.unmocked === 'passthrough' ? 'passed through' : 'blocked (503)'} · ${n.requests.length} seen, ${n.requests.filter((q) => q.inMeasuredWindow).length} in a measured window`, ''];
  for (const w of networkWarnings(n)) lines.push(`> **warning:** ${w}`, '');
  if (n.requests.length) {
    lines.push('| time | request | in flight | in a measured window |', '|---|---|---|---|');
    for (const q of n.requests) lines.push(`| ${q.time} | ${q.method} ${q.url} | ${q.inFlightMs === undefined ? 'still in flight' : `${q.inFlightMs} ms`} | ${q.inMeasuredWindow ? 'YES' : 'no'} |`);
    lines.push('');
  }
  return lines;
}

function mdRun(out: string[], run: RunRecord, h: string): void {
  const notes = runDeviceNotes(run.deviceMeta);
  if (notes.length) out.push('', `${h} Device state`, '', ...notes.map((n) => `- ${n}`));
  if (run.setup.steps.length) {
    out.push('', `${h} Setup steps (run once)`, '', ...run.setup.steps.map((s) => `- ${s.kind} "${s.instruction}" ${s.ms}ms — ${src(s)}`));
  }
  for (const m of run.measures) {
    out.push('', `${h} measure \`${m.name}\``);
    metricsMd(out, m.aggregate, m.budgets, '');
    out.push('', '| # | phase | run | reset | ready | initialDisplay | fullDisplay | cpu% | cpu ms | memMB | jank% | hitch ms/s | window ms | samples |', '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|');
    for (const it of m.iterations) {
      out.push(`| ${it.n} | ${it.phase} | ${phaseCell(it.run)} | ${phaseCell(it.reset)} | ${phaseCell(it.ready)} | ${fmt(it.metrics.initialDisplay)} | ${fmt(it.metrics.fullDisplay)} | ${fmt(it.metrics.cpu)} | ${fmt(it.metrics.cpuTime)} | ${fmt(it.metrics.memory)} | ${fmt(it.metrics.jank)} | ${fmt(it.metrics.hitch)} | ${fmt(it.windowMs)} | ${fmt(it.sampleCount)}${it.metricsGap ? ` GAP: ${it.metricsGap}` : ''}${it.displayNote ? ` DISPLAY: ${it.displayNote}` : ''}${it.unmocked?.length ? ` UNMOCKED: ${it.unmocked.map(describeUnmocked).join('; ')}` : ''} |`);
    }
  }
}
