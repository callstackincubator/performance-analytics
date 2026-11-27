import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { findDeviceApp } from './signing.ts';
import { isSimulatorUdid } from './target.ts';

/**
 * agent-device drives a real iPhone through an XCUITest runner app it builds and installs on the phone. iOS only installs
 * an app signed for a team that owns its bundle id, and agent-device's default (`com.callstack.agentdevice.runner`, team
 * 2S799L9W4M) belongs to Callstack. So `perfkit-cli run` signs the runner with the user's own team before e2e starts:
 *   AGENT_DEVICE_IOS_TEAM_ID   from the shell, else the team that signed the built app, else DEVELOPMENT_TEAM in the Xcode project
 *   AGENT_DEVICE_IOS_BUNDLE_ID from the shell, else `com.perfkit.runner.<team>` (one App ID per team, stable across runs)
 * A running agent-device daemon keeps the environment it started with, so one started with other signing is reported.
 */

export const TEAM_VAR = 'AGENT_DEVICE_IOS_TEAM_ID';
export const BUNDLE_VAR = 'AGENT_DEVICE_IOS_BUNDLE_ID';
const DEFAULT_RUNNER_ID = 'com.callstack.agentdevice.runner';

export type DaemonInfo = { pid: number; stateDir: string; env?: Record<string, string> };

export type SigningInput = {
  env: NodeJS.ProcessEnv;
  /** The configured iOS device of the run, undefined when the run has no iOS target. */
  device?: string;
  /** Names and UDIDs of the connected physical iPhones (devicectl). */
  physical: string[];
  appTeam?: string;
  projectTeam?: string;
  /** Bundle ids of the apps installed on the phone (devicectl), empty when unknown. */
  installed?: string[];
  daemon?: DaemonInfo;
};

/** `staleDaemon`: the problem is a running agent-device daemon started with other signing; stopping it fixes it. */
export type SigningPlan = { env: Record<string, string>; notes: string[]; problem?: string; staleDaemon?: boolean };

const lower = (s: string) => s.trim().toLowerCase();
export const defaultRunnerBundleId = (team: string) => `com.perfkit.runner.${team.toLowerCase()}`;

/**
 * A runner agent-device already installed on the phone: the first bundle id ending in `agentdevice.runner`, or only its
 * `.uitests.xctrunner` companion (devicectl may list just that one), reduced to the runner id. Reusing it adds no app, which matters because a free team allows only 3 apps per device.
 */
export function findInstalledRunner(installed: string[] = []): string | undefined {
  const id = installed.find((x) => /agentdevice\.runner(\.uitests\.xctrunner)?$/i.test(x));
  return id?.replace(/\.uitests\.xctrunner$/i, '');
}

/** Bundle ids from `devicectl device info apps --json-output`. */
export function parseInstalledApps(json: string): string[] {
  try {
    const apps = (JSON.parse(json) as { result?: { apps?: { bundleIdentifier?: string }[] } }).result?.apps ?? [];
    return apps.map((a) => a.bundleIdentifier).filter((x): x is string => !!x);
  } catch {
    return [];
  }
}

export const MAX_APPS_MESSAGE = `perfkit-cli run: the iPhone refused to install the agent-device UI runner: a free developer team allows only 3 apps on a device.
Delete an old runner or another free-profile app from the phone, then rerun.`;

/** True when a runner log shows iOS rejecting the install for the free-profile app limit (MIInstallerErrorDomain 13). */
export const isMaxAppsError = (log: string) => /maximum number of installed apps/i.test(log);

/** True when the configured device is a physical iPhone: its name or UDID is connected as physical, or it is a phone UDID. */
export function isPhysicalIos(device: string, physical: string[]): boolean {
  if (physical.some((p) => lower(p) === lower(device))) return true;
  return /^[0-9A-F]{8}-[0-9A-F]{16}$/i.test(device.trim()) && !isSimulatorUdid(device.trim());
}

export function planRunnerSigning(i: SigningInput): SigningPlan {
  if (!i.device || !isPhysicalIos(i.device, i.physical)) return { env: {}, notes: [] };
  const shellTeam = i.env[TEAM_VAR]?.trim();
  const team = shellTeam || i.appTeam || i.projectTeam;
  if (!team) {
    return {
      env: {},
      notes: [],
      problem: `perfkit-cli run: cannot sign the agent-device UI runner for '${i.device}': no Apple team found.
agent-device installs a runner app on the iPhone, and iOS only installs apps signed by your team. Either:
  - build the app for the phone first (perfkit-cli build ios --device '${i.device}'), so perfkit-cli reads the team that signed it, or
  - set ${TEAM_VAR}=<your team id> (Xcode > Settings > Accounts; a free personal team works).`,
    };
  }
  const reused = findInstalledRunner(i.installed);
  const bundle = i.env[BUNDLE_VAR]?.trim() || reused || defaultRunnerBundleId(team);
  const env: Record<string, string> = {};
  const notes: string[] = [];
  if (!shellTeam) env[TEAM_VAR] = team;
  if (!i.env[BUNDLE_VAR]?.trim()) env[BUNDLE_VAR] = bundle;
  if (Object.keys(env).length) {
    const from = shellTeam ? TEAM_VAR : i.appTeam ? 'the built app' : 'the Xcode project';
    notes.push(`perfkit-cli run: signing the agent-device UI runner with team ${team} (from ${from}) as ${bundle}; set ${TEAM_VAR} / ${BUNDLE_VAR} to override.`);
    if (!i.env[BUNDLE_VAR]?.trim() && reused) notes.push(`perfkit-cli run: reusing the runner already installed on the phone (${reused}), so no app is added.`);
    else if (!i.env[BUNDLE_VAR]?.trim() && i.installed?.length) notes.push(`perfkit-cli run: no agent-device runner is installed on the phone, so ${bundle} will be added. A free developer team allows only 3 apps per device: delete one first if the install fails.`);
  }
  if (i.daemon) {
    const dTeam = i.daemon.env?.[TEAM_VAR] ?? '';
    const dBundle = i.daemon.env?.[BUNDLE_VAR] || DEFAULT_RUNNER_ID;
    const stop = `npx agent-device daemon stop --state-dir ${i.daemon.stateDir}`;
    if (!i.daemon.env) {
      notes.push(`perfkit-cli run: an agent-device daemon (pid ${i.daemon.pid}) is running and its signing could not be read; it keeps the environment it started with. If the runner fails to sign, run: ${stop}`);
    } else if (dTeam !== team || dBundle !== bundle) {
      return {
        env,
        notes,
        staleDaemon: true,
        problem: `perfkit-cli run: an agent-device daemon (pid ${i.daemon.pid}) is running with other runner signing (team ${dTeam || 'none'}, ${dBundle}) and keeps it for every run, so the runner would not sign for team ${team}.
Stop it (this ends its open agent-device sessions), then rerun:
  ${stop}`,
      };
    }
  }
  return { env, notes };
}

/** `TeamIdentifier=ABCDE12345` from `codesign -dv` (printed on stderr). */
export function parseCodesignTeam(text: string): string | undefined {
  const m = /^TeamIdentifier=(\w+)$/m.exec(text);
  return m && m[1] !== 'not' ? m[1] : undefined;
}

/** The first non-empty `DEVELOPMENT_TEAM = X;` in a project.pbxproj. */
export function parsePbxprojTeam(text: string): string | undefined {
  for (const m of text.matchAll(/DEVELOPMENT_TEAM\s*=\s*"?(\w+)"?\s*;/g)) return m[1];
  return undefined;
}

/** Names and UDIDs of physical devices from `devicectl list devices --json-output`. */
export function parsePhysicalDevices(json: string): string[] {
  try {
    const devices = (JSON.parse(json) as { result?: { devices?: { deviceProperties?: { name?: string }; hardwareProperties?: { reality?: string; udid?: string } }[] } }).result?.devices ?? [];
    return devices.filter((d) => d.hardwareProperties?.reality === 'physical').flatMap((d) => [d.deviceProperties?.name, d.hardwareProperties?.udid].filter((x): x is string => !!x));
  } catch {
    return [];
  }
}

/** `KEY=value` pairs of the agent-device signing vars from `ps -wwE` output (the command line followed by the environment). */
export function parsePsEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of text.matchAll(/(?:^|\s)(AGENT_DEVICE_IOS_[A-Z_]+)=(\S*)/g)) out[m[1]] = m[2];
  return out;
}

/** stdout + stderr of a command, '' when it cannot run (codesign -dv prints on stderr). */
type Exec = (cmd: string, args: string[]) => string;
const realExec: Exec = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 20000, maxBuffer: 16 * 1024 * 1024 });
  return `${r.stdout ?? ''}${r.stderr ?? ''}`;
};

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Reads everything planRunnerSigning needs from the machine. Each probe failing just leaves its field empty. */
export function probeRunnerSigning(root: string, device: string | undefined, env: NodeJS.ProcessEnv = process.env, exec: Exec = realExec): SigningInput {
  if (!device) return { env, physical: [] };
  const physical = parsePhysicalDevices(exec('xcrun', ['devicectl', 'list', 'devices', '--quiet', '--json-output', '-']));
  const base: SigningInput = { env, device, physical };
  if (!isPhysicalIos(device, physical)) return base;
  const installed = parseInstalledApps(exec('xcrun', ['devicectl', 'device', 'info', 'apps', '--include-all-apps', '--quiet', '--device', device, '--json-output', '-']));
  const app = findDeviceApp(root);
  const appTeam = app ? parseCodesignTeam(exec('codesign', ['-dv', app])) : undefined;
  let projectTeam: string | undefined;
  const ios = join(root, 'ios');
  if (existsSync(ios)) {
    for (const p of readdirSync(ios).filter((f) => f.endsWith('.xcodeproj'))) {
      const f = join(ios, p, 'project.pbxproj');
      if (existsSync(f)) projectTeam ??= parsePbxprojTeam(readFileSync(f, 'utf8'));
    }
  }
  const stateDir = env.AGENT_DEVICE_STATE_DIR?.trim() || join(homedir(), '.agent-device');
  let daemon: DaemonInfo | undefined;
  try {
    const pid = Number((JSON.parse(readFileSync(join(stateDir, 'daemon.json'), 'utf8')) as { pid?: unknown }).pid);
    if (Number.isInteger(pid) && pid > 0 && alive(pid)) {
      const ps = exec('ps', ['-wwE', '-o', 'command=', '-p', String(pid)]);
      daemon = { pid, stateDir, env: ps.trim() ? parsePsEnv(ps) : undefined };
    }
  } catch {}
  return { ...base, appTeam, projectTeam, installed, daemon };
}

/** True when the e2e run includes the iOS target: no --target, or a target name that says ios/iphone. */
export function runIncludesIos(args: string[]): boolean {
  const i = args.findIndex((a) => a === '--target' || a.startsWith('--target='));
  if (i < 0) return true;
  const v = args[i].includes('=') ? args[i].split('=')[1] : args[i + 1];
  return /ios|iphone/i.test(v ?? '');
}

/** True when a runner log written since `since` (ms) shows the free-profile app limit; older logs are stale. */
export function runnerLogShowsMaxApps(since: number, stateDir = join(process.env.AGENT_DEVICE_STATE_DIR?.trim() || join(homedir(), '.agent-device'))): boolean {
  try {
    const sessions = join(stateDir, 'sessions');
    return readdirSync(sessions).some((d) => {
      const f = join(sessions, d, 'runner.log');
      return existsSync(f) && statSync(f).mtimeMs >= since && isMaxAppsError(readFileSync(f, 'utf8').slice(-20000));
    });
  } catch {
    return false;
  }
}
