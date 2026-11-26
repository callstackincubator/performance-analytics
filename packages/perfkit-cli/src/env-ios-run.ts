/**
 * iOS device-environment controls, shell half: runs the `xcrun devicectl` commands env-ios.ts plans and reports each option as
 * an EnvResult (same shape as Android's). Commands go through an injectable Runner. No snapshot or restore file: nothing here
 * can be undone (see env-ios.ts).
 */
import { execFile, execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { attempt, type Runner } from './doctor-probe.ts';
import { parseInstalledApps, parseRunningProcesses, planIosInstall, processesToClose, type InstalledApp, type IosWanted } from './env-ios.ts';
import type { EnvResult } from './env-run.ts';
import { findDeviceApp } from './signing.ts';

const exec = promisify(execFile);
/** Install and uninstall move a whole app: the doctor runner's 20 s is too short. */
export const iosRunner: Runner = async (cmd, args) => (await exec(cmd, args, { encoding: 'utf8', timeout: 300000, maxBuffer: 64 * 1024 * 1024 })).stdout;

const msg = (e: unknown) => ((e as Error & { stderr?: string }).stderr?.trim() || (e as Error).message).split('\n').filter((l) => l.trim()).slice(-1)[0]?.trim().slice(0, 200) ?? 'failed';
const devicectl = (udid: string, args: string[]) => ['devicectl', 'device', ...args, '--device', udid];
const json = (udid: string, args: string[]) => [...devicectl(udid, args), '--quiet', '--json-output', '-'];
const CONCURRENCY = 4;

export type IosApplyInput = { udid: string; wanted: IosWanted; run?: Runner };

async function readApps(udid: string, run: Runner): Promise<InstalledApp[]> {
  return parseInstalledApps(await run('xcrun', json(udid, ['info', 'apps', '--include-all-apps'])));
}

/** otherApps: terminate every user app process (and appex) except the app under test. */
async function closeOtherApps(i: Required<Pick<IosApplyInput, 'udid'>> & { wanted: IosWanted; run: Runner }): Promise<EnvResult> {
  const { udid, wanted, run } = i;
  let targets;
  try {
    const [apps, procs] = await Promise.all([readApps(udid, run), run('xcrun', json(udid, ['info', 'processes']))]);
    targets = processesToClose(apps, parseRunningProcesses(procs), wanted.appId);
  } catch (e) {
    return { option: 'otherApps', status: 'skipped', before: 'unknown', error: `could not read apps/processes: ${msg(e)}` };
  }
  const before = `${new Set(targets.map((t) => t.bundleId)).size} user apps running (${targets.length} processes)`;
  const note = 'nothing to restore: terminated apps are not restarted';
  if (!targets.length) return { option: 'otherApps', status: 'already-set', before, after: before, note };
  const failed: string[] = [];
  const queue = [...targets];
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    for (let t = queue.shift(); t; t = queue.shift()) {
      try {
        await run('xcrun', devicectl(udid, ['process', 'terminate', '--pid', String(t.pid)]));
      } catch (e) {
        failed.push(`${t.bundleId} (pid ${t.pid}): ${msg(e)}`);
      }
    }
  }));
  // read back: a targeted pid still running means it did not die. Respawned apps get new pids and are not counted (best-effort, like Android).
  let alive = failed.length;
  try {
    const still = new Set(parseRunningProcesses(await run('xcrun', json(udid, ['info', 'processes']))).map((p) => p.pid));
    const gone = targets.filter((t) => !still.has(t.pid));
    alive = targets.length - gone.length;
  } catch (e) {
    return { option: 'otherApps', status: 'failed', before, error: `could not read back processes: ${msg(e)}`, note };
  }
  const after = `${targets.length - alive} of ${targets.length} processes terminated`;
  return alive ? { option: 'otherApps', status: 'failed', before, after, error: `${alive} process(es) still running${failed.length ? `: ${failed.slice(0, 3).join('; ')}` : ''}`, note } : { option: 'otherApps', status: 'applied', before, after, note };
}

/** install: uninstall + install the built .app (clear-data and fresh are the same on iOS). */
async function installApp(i: { udid: string; wanted: IosWanted; run: Runner }): Promise<EnvResult> {
  const { udid, wanted, run } = i;
  const note = 'nothing to restore: app data is not recoverable';
  let apps: InstalledApp[] | undefined;
  try {
    apps = await readApps(udid, run);
  } catch {
    apps = undefined; // unknown: the uninstall still runs
  }
  const installed = apps ? apps.some((a) => a.bundleId === wanted.appId) : undefined;
  const before = installed === undefined ? 'unknown' : installed ? 'installed' : 'not installed';
  const plan = planIosInstall(wanted, installed, !!wanted.app && existsSync(wanted.app));
  if (plan.kind === 'skip') return { option: 'install', status: 'skipped', before, error: plan.reason };
  if (plan.kind === 'already-set') return { option: 'install', status: 'already-set', before, after: before };
  for (const s of plan.steps) {
    try {
      await run('xcrun', devicectl(udid, s.args));
    } catch (e) {
      return { option: 'install', status: 'failed', before, error: `${s.label}: ${msg(e)}`, note };
    }
  }
  try {
    const after = (await readApps(udid, run)).some((a) => a.bundleId === wanted.appId);
    return after ? { option: 'install', status: 'applied', before, after: 'reinstalled, data cleared', note } : { option: 'install', status: 'failed', before, after: 'not installed', error: `${wanted.appId} not installed after devicectl install`, note };
  } catch (e) {
    return { option: 'install', status: 'failed', before, error: `could not read back apps: ${msg(e)}`, note };
  }
}

/** Applies the iOS options in `wanted`, in the Android order (otherApps, then install). One result per requested option. Never throws. */
export async function applyIosEnvironment(i: IosApplyInput): Promise<EnvResult[]> {
  const run = i.run ?? iosRunner;
  const results: EnvResult[] = [];
  if (i.wanted.otherApps) results.push(await closeOtherApps({ udid: i.udid, wanted: i.wanted, run }));
  if (i.wanted.install && i.wanted.install !== 'keep') results.push(await installApp({ udid: i.udid, wanted: i.wanted, run }));
  return results;
}

export type IosAppDeps = { find?: (root: string) => string | undefined; bundleIdOf?: (app: string) => Promise<string | undefined>; exists?: (p: string) => boolean };

const plistBundleIdSync = (app: string): string | undefined => {
  try {
    return execFileSync('plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', join(app, 'Info.plist')], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return undefined;
  }
};

const plistBundleId = async (app: string): Promise<string | undefined> => {
  const p = await attempt(() => exec('plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', join(app, 'Info.plist')], { encoding: 'utf8' }).then((r) => r.stdout));
  return p.ok ? p.out.trim() : undefined;
};

/**
 * The `.app` to reinstall: the declared `app`, else the newest Release-iphoneos build in the project. Only returned when its
 * CFBundleIdentifier is the app under test, so a stale or unrelated build is never installed over the user's app.
 */
export async function resolveIosApp(o: { app?: string; root: string; appId?: string }, d: IosAppDeps = {}): Promise<string | undefined> {
  // the newest Release-iphoneos app *of this bundle id*: DerivedData also holds other projects' (and the other example's) device builds
  const path = o.app ?? (d.find ?? ((r) => findDeviceApp(r, 0, undefined, o.appId ? (a) => plistBundleIdSync(a) === o.appId : undefined)))(o.root);
  if (!path || !o.appId) return path;
  if (!(d.exists ?? existsSync)(path)) return path; // the missing file is reported by the plan, with the path
  return (await (d.bundleIdOf ?? plistBundleId)(path)) === o.appId ? path : undefined;
}
