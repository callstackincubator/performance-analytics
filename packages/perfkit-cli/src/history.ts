/**
 * Bounded run history per test, next to the report output: `performance/reports/history/<test>--<target>/<stamp>.json`.
 * One entry per `perfkit-cli run` invocation (re-written by each of its runs), holding only what cross-run comparison needs
 * (status and deviceMeta), not the full report. The reports directory is self-gitignored, so history never reaches git.
 */
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { compareWarnings, type DeviceMeta } from './device-meta.ts';

export const HISTORY_DIR = 'history';
/** Retention: the newest N invocations per test+target; older entries are deleted on each write. `PERFKIT_HISTORY_KEEP` overrides (0 disables history). */
export const DEFAULT_HISTORY_KEEP = 10;

export type HistoryEntry = {
  title: string;
  /** The platform the run measured (`ios` / `android`; the device name when unknown), so a device change is compared, not a fresh history. */
  target: string;
  stamp: string;
  startedAt: string;
  status: 'passed' | 'failed';
  deviceMeta?: DeviceMeta;
};

export type PreviousRun = { startedAt: string; warnings: string[] };

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'x';
export const historyKey = (title: string, target: string) => `${slug(title)}--${slug(target)}`;

export function historyKeep(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.PERFKIT_HISTORY_KEEP);
  return env.PERFKIT_HISTORY_KEEP !== undefined && env.PERFKIT_HISTORY_KEEP !== '' && Number.isInteger(n) && n >= 0 ? n : DEFAULT_HISTORY_KEEP;
}

/** Entries of one test+target, oldest first (stamps sort chronologically). Unreadable files are skipped. */
export function readHistory(reportDir: string, title: string, target: string): HistoryEntry[] {
  const dir = join(reportDir, HISTORY_DIR, historyKey(title, target));
  let files: string[] = [];
  try {
    files = readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
  } catch {}
  const out: HistoryEntry[] = [];
  for (const f of files) {
    try {
      out.push(JSON.parse(readFileSync(join(dir, f), 'utf8')) as HistoryEntry);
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
 * Returns undefined for a first run, or when history is disabled.
 */
export function recordRun(reportDir: string, entry: HistoryEntry, keep = historyKeep()): PreviousRun | undefined {
  if (keep === 0) return undefined;
  const prev = readHistory(reportDir, entry.title, entry.target).filter((e) => e.stamp !== entry.stamp).pop();
  const dir = join(reportDir, HISTORY_DIR, historyKey(entry.title, entry.target));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${entry.stamp}.json`), JSON.stringify(entry, null, 2) + '\n');
  pruneHistory(reportDir, historyKey(entry.title, entry.target), keep);
  return prev ? { startedAt: prev.startedAt, warnings: changedConditions(prev, entry) } : undefined;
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
