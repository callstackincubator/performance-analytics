/**
 * iOS device-environment controls, pure half: parse `xcrun devicectl` JSON, decide which processes to terminate, and plan
 * `install`. No I/O here; env-ios-run.ts runs it. Commands were verified on a real iPhone.
 *
 * Nothing here needs a restore step: terminated apps are not restarted, and an uninstalled-then-reinstalled app cannot be
 * put back. (Same as Android's otherApps / install.)
 */
import { fileURLToPath } from 'node:url';

export type IosWanted = {
  otherApps?: 'closed';
  install?: 'keep' | 'clear-data' | 'fresh';
  /** The app under test: never terminated, target of `install`. */
  appId?: string;
  /** The built `.app` to reinstall. Resolved by the caller (and checked against appId) before it gets here. */
  app?: string;
};

export type InstalledApp = { bundleId: string; /** Device path of the `.app` directory, no trailing slash. */ dir: string };
export type RunningProcess = { pid: number; /** Device path of the executable. */ executable: string };
export type CloseTarget = { pid: number; bundleId: string };

const devicePath = (urlOrPath: string): string => (urlOrPath.startsWith('file:') ? fileURLToPath(urlOrPath) : urlOrPath).replace(/\/$/, '');

/** `device info apps --include-all-apps --json-output` -> every installed app with its `.app` directory (from `url`). */
export function parseInstalledApps(json: string): InstalledApp[] {
  const apps = (JSON.parse(json) as { result?: { apps?: { bundleIdentifier?: string; url?: string }[] } }).result?.apps ?? [];
  return apps.filter((a) => a.bundleIdentifier && a.url).map((a) => ({ bundleId: a.bundleIdentifier!, dir: devicePath(a.url!) }));
}

/** `device info processes --json-output` -> pid + executable path of every process. */
export function parseRunningProcesses(json: string): RunningProcess[] {
  const procs = (JSON.parse(json) as { result?: { runningProcesses?: { executable?: string; processIdentifier?: number }[] } }).result?.runningProcesses ?? [];
  return procs.filter((p) => p.executable && Number.isInteger(p.processIdentifier) && p.processIdentifier! > 0).map((p) => ({ pid: p.processIdentifier!, executable: devicePath(p.executable!) }));
}

/**
 * Where user-facing apps live. Everything the user installs, and every removable Apple app (Notes, Safari, Camera, Calendar...),
 * is under this directory. The OS itself (SpringBoard, Settings, Phone, daemons) lives in /System, /Applications, /usr, /sbin or
 * the cryptex volumes, so it is never matched. Nothing outside this directory is ever terminated.
 */
export const USER_APP_ROOT = '/private/var/containers/Bundle/Application/';
const inUserRoot = (p: string) => p.replace(/^\/var\//, '/private/var/').startsWith(USER_APP_ROOT);

/** Test tooling that must survive: the agent-device UI runner (and any xctrunner host driving this run). */
export const IOS_TEST_TOOLING = /(^|\.)agentdevice(\.|$)|\.xctrunner$/i;

/** `<...>/Foo.app/PlugIns/X.appex/X` -> `<...>/Foo.app`: the app that owns an executable, so appex processes map to their app. */
export function owningAppDir(executable: string): string | undefined {
  const m = /^(.*?\.app)(\/|$)/.exec(executable);
  return m ? m[1] : undefined;
}

/**
 * Processes to terminate: every process of an installed app under USER_APP_ROOT (its main executable and its app extensions),
 * except the app under test and test tooling. An executable whose `.app` is not in the installed-apps list is left alone.
 */
export function processesToClose(apps: InstalledApp[], procs: RunningProcess[], appId?: string): CloseTarget[] {
  const byDir = new Map<string, string>();
  for (const a of apps) if (inUserRoot(a.dir)) byDir.set(a.dir.replace(/^\/var\//, '/private/var/'), a.bundleId);
  const out: CloseTarget[] = [];
  for (const p of procs) {
    const dir = owningAppDir(p.executable.replace(/^\/var\//, '/private/var/'));
    const bundleId = dir && byDir.get(dir);
    if (!bundleId || bundleId === appId || IOS_TEST_TOOLING.test(bundleId)) continue;
    out.push({ pid: p.pid, bundleId });
  }
  return out.sort((a, b) => a.pid - b.pid);
}

export type IosPlan =
  | { kind: 'skip'; reason: string }
  | { kind: 'already-set' }
  | { kind: 'apply'; steps: { args: string[]; label: string }[] };

/**
 * `install` for iOS. clear-data and fresh are the same on iOS: devicectl has no way to delete an app's data (copy only goes
 * to/from the device), so both are uninstall + install of the built `.app`. `appInstalled` is undefined when the read failed:
 * the uninstall then runs anyway; it is skipped only when the app is known to be absent.
 */
export function planIosInstall(w: IosWanted, appInstalled: boolean | undefined, appExists: boolean): IosPlan {
  if (w.install === undefined || w.install === 'keep') return { kind: 'already-set' };
  if (!w.appId) return { kind: 'skip', reason: 'install needs appId' };
  if (!w.app) return { kind: 'skip', reason: `install '${w.install}' needs the built .app (set perf.environment({ app: '<path>.app' }) or build with perfkit-cli build ios --device)` };
  if (!appExists) return { kind: 'skip', reason: `app not found: ${w.app} (nothing uninstalled)` }; // before the uninstall, which would otherwise delete the app
  return {
    kind: 'apply',
    steps: [...(appInstalled === false ? [] : [{ args: ['uninstall', 'app', w.appId], label: 'uninstall' }]), { args: ['install', 'app', w.app], label: 'install' }],
  };
}
