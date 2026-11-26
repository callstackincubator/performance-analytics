import { execFile } from 'node:child_process';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { MetricsTarget } from './types.ts';

const execute = promisify(execFile);
export type DeviceApp = { bundleId: string; pid: number };
type Run = (file: string, args: string[], options: { encoding: 'utf8'; timeout: number; maxBuffer: number; signal?: AbortSignal }) => Promise<{ stdout: string }>;
const settings = (signal?: AbortSignal) => ({ encoding: 'utf8' as const, timeout: 15000, maxBuffer: 4 * 1024 * 1024, signal });

/** `launchctl list` rows of the simulator: `<pid> <status> UIKitApplication:<bundle>[…]`. */
export function parseRunningApps(output: string): DeviceApp[] {
  const apps: DeviceApp[] = [];
  for (const line of output.split('\n')) {
    const match = /^\s*(\d+)\s+-?\d+\s+UIKitApplication:([^\[\s]+)\[/.exec(line);
    if (match === null || match[2].startsWith('com.apple.')) continue;
    const pid = Number(match[1]);
    if (Number.isSafeInteger(pid) && pid > 0) apps.push({ bundleId: match[2], pid });
  }
  return apps;
}

const devicePath = (url: string) => fileURLToPath(url).replace(/^\/private\/var\//, '/var/').replace(/\/$/, '');

/** devicectl JSON: map each running executable's `.app` directory to a developer-installed bundle id. */
export function parsePhysicalApps(apps: string, processes: string): DeviceApp[] {
  const installed = (JSON.parse(apps) as { result?: { apps?: { bundleIdentifier?: string; url?: string; builtByDeveloper?: boolean }[] } }).result?.apps ?? [];
  const running = (JSON.parse(processes) as { result?: { runningProcesses?: { executable?: string; processIdentifier?: number }[] } }).result?.runningProcesses ?? [];
  const bundles = new Map<string, string>();
  for (const app of installed) {
    if (app.builtByDeveloper === false || !app.bundleIdentifier || !app.url || app.bundleIdentifier.startsWith('com.apple.')) continue;
    bundles.set(devicePath(app.url), app.bundleIdentifier);
  }
  const result: DeviceApp[] = [];
  for (const p of running) {
    if (!p.executable || !Number.isInteger(p.processIdentifier) || p.processIdentifier! <= 0) continue;
    const bundleId = bundles.get(dirname(devicePath(p.executable)));
    if (bundleId) result.push({ bundleId, pid: p.processIdentifier! });
  }
  return result;
}

/** First pid of `pidof` output (`123 456`). */
export function parsePidof(output: string): number | undefined {
  const pid = Number(output.trim().split(/\s+/)[0]);
  return Number.isSafeInteger(pid) && pid > 0 ? pid : undefined;
}

/** pid of the running app main process, or undefined when it is not running. */
export async function resolvePid(target: MetricsTarget, appId: string, signal?: AbortSignal, run: Run = execute as unknown as Run): Promise<number | undefined> {
  if (target.platform === 'android') {
    try {
      return parsePidof((await run('adb', ['-s', target.id, 'shell', 'pidof', appId], settings(signal))).stdout);
    } catch {
      return undefined; // pidof exits 1 when nothing runs
    }
  }
  if (target.kind === 'device') {
    const options = ['--device', target.id, '--quiet', '--timeout', '10', '--omit-deprecated-fields-in-json', '--json-output', '-'];
    const [apps, processes] = await Promise.all([
      run('/usr/bin/xcrun', ['devicectl', 'device', 'info', 'apps', '--no-include-default-apps', ...options], settings(signal)),
      run('/usr/bin/xcrun', ['devicectl', 'device', 'info', 'processes', ...options], settings(signal)),
    ]);
    return parsePhysicalApps(apps.stdout, processes.stdout).find((a) => a.bundleId === appId)?.pid;
  }
  const out = await run('xcrun', ['simctl', 'spawn', target.id, 'launchctl', 'list'], { ...settings(signal), timeout: 5000, maxBuffer: 1024 * 1024 });
  return parseRunningApps(out.stdout).find((a) => a.bundleId === appId)?.pid;
}
