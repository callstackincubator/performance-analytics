/**
 * Android device-environment lifecycle, shell half: snapshot -> apply -> verify -> restore, with the snapshot persisted to a file
 * before anything changes so `restoreFromFile` works after a crash. Plan/verify logic lives in env.ts.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ANDROID_PROBES, attempt, defaultRunner, type Runner } from './doctor-probe.ts';
import { type Probes } from './doctor.ts';
import { describe, EXTRA_PROBES, planOption, requestedOptions, restoreSteps, SETTING_KEYS, snapshotFromProbes, verifyOption, verifyRestore, type EnvOption, type EnvWanted, type Snapshot, type Step } from './env.ts';

export type EnvStatus = 'applied' | 'already-set' | 'failed' | 'skipped';
export type EnvResult = { option: EnvOption; status: EnvStatus; before: string; after?: string; error?: string; note?: string };
export type RestoreStatus = 'restored' | 'failed' | 'nothing-to-restore';
export type RestoreResult = { option: EnvOption; status: RestoreStatus; snapshot: string; after?: string; error?: string; note?: string };

export type SnapshotFile = { version: 1; serial: string; takenAt: string; wanted: EnvWanted; snapshot: Snapshot; /** Options whose apply began; restore covers exactly these. */ touched: EnvOption[]; restored: boolean };

export const SNAPSHOT_NAME = 'env-snapshot.json';

const adb = (serial: string, step: Step) => ['-s', serial, ...step.args];

/** Reads the device; reuses the doctor reads. Never throws. */
export async function readState(serial: string, run: Runner = defaultRunner): Promise<Snapshot> {
  const cmds: Record<string, string> = { ...ANDROID_PROBES, ...EXTRA_PROBES };
  const keys = [...SETTING_KEYS, 'power', 'packages'];
  const probes: Probes = Object.fromEntries(await Promise.all(keys.map(async (k) => [k, await attempt(() => run('adb', ['-s', serial, 'shell', cmds[k]]))] as const)));
  return snapshotFromProbes(probes);
}

function writeFileAtomic(path: string, data: unknown) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
  renameSync(tmp, path);
}

/** Set by a signal: apply stops issuing commands so it does not race the restore. */
let aborting = false;

async function runSteps(serial: string, steps: Step[], run: Runner, ignoreAbort = false): Promise<string[]> {
  const outs: string[] = [];
  for (const s of steps) {
    if (aborting && !ignoreAbort) throw new Error('interrupted');
    outs.push(await run('adb', adb(serial, s)));
  }
  return outs;
}
const msg = (e: unknown) => ((e as Error & { stderr?: string }).stderr?.trim() || (e as Error).message).split('\n')[0].slice(0, 200);

/**
 * Snapshots, writes the snapshot file, then applies each requested option and reads it back.
 * Returns one result per requested option. `onSnapshotWritten` lets the caller arm signal hooks before the first change.
 */
export async function applyEnvironment(o: { serial: string; wanted: EnvWanted; outDir: string; run?: Runner }): Promise<{ results: EnvResult[]; file: string }> {
  const run = o.run ?? defaultRunner;
  const file = join(o.outDir, SNAPSHOT_NAME);
  const snapshot = await readState(o.serial, run);
  const state: SnapshotFile = { version: 1, serial: o.serial, takenAt: new Date().toISOString(), wanted: o.wanted, snapshot, touched: [], restored: false };
  writeFileAtomic(file, state);
  const results: EnvResult[] = [];
  for (const opt of requestedOptions(o.wanted)) {
    const before = describe(opt, snapshot);
    const plan = planOption(opt, o.wanted, snapshot);
    if (plan.kind === 'skip') {
      results.push({ option: opt, status: 'skipped', before, error: plan.reason });
      continue;
    }
    if (opt === 'install' && o.wanted.install === 'fresh' && o.wanted.apk && !existsSync(o.wanted.apk)) {
      results.push({ option: opt, status: 'skipped', before, error: `apk not found: ${o.wanted.apk} (nothing uninstalled)` }); // before the uninstall step, which would otherwise delete the app
      continue;
    }
    const note = opt === 'otherApps' ? 'nothing to restore: stopped apps are not restarted' : opt === 'install' && o.wanted.install !== 'keep' ? 'nothing to restore: app data is not recoverable' : undefined;
    if (plan.kind === 'already-set') {
      results.push({ option: opt, status: 'already-set', before, after: before, note });
      continue;
    }
    state.touched.push(opt);
    writeFileAtomic(file, state); // before the first command of this option, so a crash mid-option still restores it
    try {
      const outs = await runSteps(o.serial, plan.steps, run);
      let after = await readState(o.serial, run);
      let err = verifyOption(opt, o.wanted, after, outs);
      if (err && opt !== 'install') {
        await new Promise((r) => setTimeout(r, 1500)); // settings land asynchronously for a moment
        after = await readState(o.serial, run);
        err = verifyOption(opt, o.wanted, after, outs);
      }
      results.push(err ? { option: opt, status: 'failed', before, after: describe(opt, after), error: err, note } : { option: opt, status: 'applied', before, after: describe(opt, after), note });
    } catch (e) {
      results.push({ option: opt, status: 'failed', before, error: msg(e), note });
    }
  }
  return { results, file };
}

/** Restores every touched option from the snapshot file and reads each back. Idempotent: a second call is a no-op. */
export async function restoreFromFile(file: string, run: Runner = defaultRunner): Promise<RestoreResult[]> {
  if (!existsSync(file)) throw new Error(`no snapshot file at ${file}`);
  const state = JSON.parse(readFileSync(file, 'utf8')) as SnapshotFile;
  if (state.version !== 1) throw new Error(`unsupported snapshot version ${state.version}`);
  const results: RestoreResult[] = [];
  const all = requestedOptions(state.wanted).filter((o) => state.touched.includes(o));
  for (const opt of all) {
    const snapshot = describe(opt, state.snapshot);
    const steps = restoreSteps(opt, state.snapshot);
    if ('nothing' in steps) {
      results.push({ option: opt, status: 'nothing-to-restore', snapshot, note: steps.nothing });
      continue;
    }
    try {
      await runSteps(state.serial, steps, run, true);
      let after = await readState(state.serial, run);
      let err = verifyRestore(opt, state.snapshot, after);
      if (err) {
        await new Promise((r) => setTimeout(r, 1500));
        after = await readState(state.serial, run);
        err = verifyRestore(opt, state.snapshot, after);
      }
      results.push(err ? { option: opt, status: 'failed', snapshot, after: describe(opt, after), error: err } : { option: opt, status: 'restored', snapshot, after: describe(opt, after) });
    } catch (e) {
      results.push({ option: opt, status: 'failed', snapshot, error: msg(e) });
    }
  }
  if (results.every((r) => r.status !== 'failed')) writeFileAtomic(file, { ...state, touched: [], restored: true });
  return results;
}

/**
 * apply -> fn -> restore, with restore guaranteed on fn failure, SIGINT and SIGTERM (exit 130 / 143 after restoring).
 * SIGKILL cannot be caught: use `restoreFromFile` on the snapshot file.
 */
export async function withEnvironment<T>(o: { serial: string; wanted: EnvWanted; outDir: string; run?: Runner }, fn: (results: EnvResult[]) => Promise<T>): Promise<{ value?: T; error?: unknown; results: EnvResult[]; restore: RestoreResult[] }> {
  const run = o.run ?? defaultRunner;
  const file = join(o.outDir, SNAPSHOT_NAME);
  const cleanup = armSignals(file, run);
  let results: EnvResult[] = [];
  try {
    ({ results } = await applyEnvironment(o));
    const value = await fn(results);
    return { value, results, restore: await restoreFromFile(file, run) };
  } catch (error) {
    return { error, results, restore: existsSync(file) ? await restoreFromFile(file, run) : [] };
  } finally {
    cleanup();
  }
}

/** Restore on SIGINT/SIGTERM, then exit with the conventional code. Returns a disarm function. */
export function armSignals(file: string, run: Runner = defaultRunner): () => void {
  let handling = false;
  const handler = (sig: NodeJS.Signals) => {
    if (handling) return;
    handling = true;
    aborting = true;
    console.error(`\nperfkit-cli env: ${sig}, restoring the device...`);
    restoreFromFile(file, run)
      .then((r) => console.error(r.map((x) => `  ${x.option}: ${x.status}${x.error ? ` (${x.error})` : ''}`).join('\n')))
      .catch((e) => console.error(`  restore failed: ${msg(e)}`))
      .finally(() => process.exit(sig === 'SIGINT' ? 130 : 143));
  };
  process.on('SIGINT', handler);
  process.on('SIGTERM', handler);
  return () => {
    aborting = false;
    process.off('SIGINT', handler);
    process.off('SIGTERM', handler);
  };
}
