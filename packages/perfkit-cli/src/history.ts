/**
 * Bounded run history per test, next to the report output: `performance/reports/history/<test>--<target>/<stamp>.json`.
 * One entry per `perfkit-cli run` invocation (re-written by each of its runs), holding only what cross-run comparison needs
 * (status and deviceMeta), not the full report. The reports directory is self-gitignored, so history never reaches git.
 */
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { compareWarnings, type DeviceMeta } from './device-meta.ts';
import { HIGHER_IS_BETTER, METRIC_KEYS, round, type Aggregate, type MetricKey } from './metrics.ts';
import type { PerfReport } from './report.ts';

export const HISTORY_DIR = 'history';
/** Retention: the newest N invocations per test+target; older entries are deleted on each write. `PERFKIT_HISTORY_KEEP` overrides (0 disables history). */
export const DEFAULT_HISTORY_KEEP = 10;
/**
 * History schema. Bump it when what an entry's numbers mean changes, so runs recorded before are never compared with new ones.
 * 2: iOS CPU/RAM come from the perfkit-sdk lab sink (phys_footprint, in-process sampling) instead of debugserver (entries without `schema` are 1).
 * 3: initialDisplay/fullDisplay are measured from app events (they were generated before), null where unreported.
 * 4: new metrics `jank` / `hitch` (iOS, from the lab stream) and no iOS `fps` (Instruments collector removed); aggregates gain two keys.
 * 5: Android frames come from the app's lab stream (jank / hitch, display events) and the Perfetto `fps` metric is gone; aggregates lose a key.
 */
export const HISTORY_SCHEMA = 5;

export type HistoryEntry = {
  /** HISTORY_SCHEMA at write time; absent on entries from before schema 2. */
  schema?: number;
  title: string;
  /** The platform the run measured (`ios` / `android`; the device name when unknown), so a device change is compared, not a fresh history. */
  target: string;
  stamp: string;
  startedAt: string;
  status: 'passed' | 'failed';
  deviceMeta?: DeviceMeta;
};

export type PreviousRun = { startedAt?: string; warnings: string[] };

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'x';
export const historyKey = (title: string, target: string) => `${slug(title)}--${slug(target)}`;

export function historyKeep(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.PERFKIT_HISTORY_KEEP);
  return env.PERFKIT_HISTORY_KEEP !== undefined && env.PERFKIT_HISTORY_KEEP !== '' && Number.isInteger(n) && n >= 0 ? n : DEFAULT_HISTORY_KEEP;
}

/** Entries of one test+target, oldest first (stamps sort chronologically). Unreadable files are skipped; `all` also returns other schema versions. */
export function readHistory(reportDir: string, title: string, target: string, all = false): HistoryEntry[] {
  const dir = join(reportDir, HISTORY_DIR, historyKey(title, target));
  let files: string[] = [];
  try {
    files = readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
  } catch {}
  const out: HistoryEntry[] = [];
  for (const f of files) {
    try {
      const e = JSON.parse(readFileSync(join(dir, f), 'utf8')) as HistoryEntry;
      if (all || (e.schema ?? 1) === HISTORY_SCHEMA) out.push(e);
    } catch {}
  }
  return out;
}

/** Warnings for conditions that differ between the previous run and this one (device, saver, thermal status, CPU caps). */
export function changedConditions(prev: HistoryEntry, cur: Pick<HistoryEntry, 'startedAt' | 'deviceMeta'>): string[] {
  return compareWarnings([
    { title: `previous run ${prev.startedAt.slice(0, 16).replace('T', ' ')}`, deviceMeta: prev.deviceMeta },
    { title: 'this run', deviceMeta: cur.deviceMeta },
  ]).map((w) => w.replace('reports differ in', 'conditions changed since the previous run:'));
}

export const staleHistoryWarning = (n: number): string =>
  `${n} earlier run${n === 1 ? '' : 's'} of this test skipped: recorded with an older history format (before iOS CPU/RAM moved to perfkit lab samples, or before display times were measured), so not comparable. \`perfkit-cli history clear\` removes them.`;

/** Deletes everything beyond the newest `keep` entries of a key. */
export function pruneHistory(reportDir: string, key: string, keep: number): void {
  const dir = join(reportDir, HISTORY_DIR, key);
  let files: string[] = [];
  try {
    files = readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
  } catch {}
  for (const f of files.slice(0, Math.max(0, files.length - keep))) rmSync(join(dir, f), { force: true });
}

/**
 * Records this invocation and compares it with the previous one (the newest entry with a different stamp).
 * Returns undefined for a first run, or when history is disabled. Earlier runs of another schema are never compared; a warning says they were skipped.
 */
export function recordRun(reportDir: string, entry: HistoryEntry, keep = historyKeep()): PreviousRun | undefined {
  if (keep === 0) return undefined;
  const earlier = readHistory(reportDir, entry.title, entry.target, true).filter((e) => e.stamp !== entry.stamp);
  const prev = earlier.filter((e) => (e.schema ?? 1) === HISTORY_SCHEMA).pop();
  const stale = earlier.length - earlier.filter((e) => (e.schema ?? 1) === HISTORY_SCHEMA).length;
  const dir = join(reportDir, HISTORY_DIR, historyKey(entry.title, entry.target));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${entry.stamp}.json`), JSON.stringify({ ...entry, schema: HISTORY_SCHEMA }, null, 2) + '\n');
  pruneHistory(reportDir, historyKey(entry.title, entry.target), keep);
  if (prev) return { startedAt: prev.startedAt, warnings: changedConditions(prev, entry) };
  return stale > 0 ? { warnings: [staleHistoryWarning(stale)] } : undefined;
}

/** `perfkit-cli history clear [filter]`: removes the history of tests whose key contains the filter (all without one). Returns the keys removed. */
export function clearHistory(reportDir: string, filter?: string): string[] {
  const root = join(reportDir, HISTORY_DIR);
  let keys: string[] = [];
  try {
    keys = readdirSync(root);
  } catch {}
  const f = filter ? slug(filter) : undefined;
  const hit = keys.filter((k) => !f || k.includes(f));
  for (const k of hit) rmSync(join(root, k), { recursive: true, force: true });
  return hit;
}

/** What one earlier run contributes to a comparison: its identity and the p50/p95 of each measure (pooled across runs when the file holds several). */
export type RunSnapshot = {
  /** Report file name, `<test-slug>-<timestamp>.json`. */
  file: string;
  title: string;
  /** Platform (or device name when unknown), as in the history key. */
  target: string;
  device: string;
  startedAt: string;
  status: 'passed' | 'failed';
  measures: { name: string; aggregate: Aggregate }[];
};

export const targetOf = (r: Pick<PerfReport, 'platform' | 'deviceMeta' | 'device'>): string => r.platform ?? r.deviceMeta?.profile?.platform ?? r.device;

export function snapshotOf(file: string, r: PerfReport): RunSnapshot {
  const pooled = new Map((r.crossRun ?? []).map((c) => [c.name, c.pooled]));
  return {
    file,
    title: r.title,
    target: targetOf(r),
    device: r.device,
    startedAt: r.startedAt,
    status: r.status,
    measures: r.measures.filter((m) => m.aggregate || pooled.has(m.name)).map((m) => ({ name: m.name, aggregate: pooled.get(m.name) ?? m.aggregate })),
  };
}

/** Runs of the same test that started before `cur`, newest first (every platform; the same platform and device are what compare cleanly, see `compareRuns().notes`). */
export function earlierRuns(cur: RunSnapshot, all: RunSnapshot[]): RunSnapshot[] {
  return all.filter((s) => s.title === cur.title && s.startedAt < cur.startedAt && s.file !== cur.file).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

/** The run to compare against by default: the newest earlier run on the same platform that has numbers (a failed run may have none), else none. */
export const defaultCompare = (cur: RunSnapshot, earlier: RunSnapshot[]): RunSnapshot | undefined => earlier.find((s) => s.target === cur.target && s.measures.length > 0);

export type StatDelta = {
  cur: number | null;
  prev: number | null;
  /** cur - prev; null when either side is missing. */
  delta: number | null;
  /** Relative change in percent; null when prev is 0 or missing. */
  pct: number | null;
  verdict: 'better' | 'worse' | 'same' | null;
};
export type MetricDelta = { metric: MetricKey; p50: StatDelta; p95: StatDelta };
export type MeasureComparison = { name: string; rows: MetricDelta[] };

export const statDelta = (metric: MetricKey, cur: number | null, prev: number | null): StatDelta => {
  if (cur === null || prev === null) return { cur, prev, delta: null, pct: null, verdict: null };
  const delta = round(cur - prev, 2);
  const higher = HIGHER_IS_BETTER.includes(metric);
  return { cur, prev, delta, pct: prev === 0 ? null : round(((cur - prev) / Math.abs(prev)) * 100, 1), verdict: delta === 0 ? 'same' : (delta > 0) === higher ? 'better' : 'worse' };
};

/** Per measure present in both runs, per metric: p50 and p95 now, before and the delta. Metrics reported by neither run are left out. */
export function compareRuns(cur: RunSnapshot, prev: RunSnapshot): MeasureComparison[] {
  return cur.measures.flatMap((m) => {
    const pm = prev.measures.find((x) => x.name === m.name);
    if (!pm) return [];
    const rows = METRIC_KEYS.filter((k) => m.aggregate[k] && (m.aggregate[k].p50 !== null || m.aggregate[k].p95 !== null || pm.aggregate[k]?.p50 != null || pm.aggregate[k]?.p95 != null)).map((k) => ({
      metric: k,
      p50: statDelta(k, m.aggregate[k].p50, pm.aggregate[k]?.p50 ?? null),
      p95: statDelta(k, m.aggregate[k].p95, pm.aggregate[k]?.p95 ?? null),
    }));
    return [{ name: m.name, rows }];
  });
}

/** Caveats on comparing two runs: another platform or device. */
export function compareNotes(cur: RunSnapshot, prev: RunSnapshot): string[] {
  if (cur.target !== prev.target) return [`different platform (${prev.target}, now ${cur.target})`];
  return cur.device !== prev.device ? [`different device (${prev.device}, now ${cur.device})`] : [];
}

/** "+1.2 (+3.1%)", "0", "n/a". */
export function fmtDelta(d: StatDelta): string {
  if (d.delta === null) return 'n/a';
  if (d.delta === 0) return '0';
  return `${d.delta > 0 ? '+' : ''}${d.delta}${d.pct === null ? '' : ` (${d.pct > 0 ? '+' : ''}${d.pct}%)`}`;
}

/** Reads every report file in a directory as a snapshot (unreadable files skipped). */
export function readSnapshots(dir: string): RunSnapshot[] {
  let files: string[] = [];
  try {
    files = readdirSync(dir).filter((f) => f.endsWith('.json'));
  } catch {}
  const out: RunSnapshot[] = [];
  for (const f of files) {
    try {
      const r = JSON.parse(readFileSync(join(dir, f), 'utf8')) as PerfReport;
      if (r.title && r.startedAt && Array.isArray(r.measures)) out.push(snapshotOf(f, r));
    } catch {}
  }
  return out;
}
