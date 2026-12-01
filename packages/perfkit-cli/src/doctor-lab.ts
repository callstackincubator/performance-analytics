/**
 * Doctor's lab-mode checks (the app streams CPU/RAM, frames and display events to a sink on this Mac): is the SDK installed, was the
 * build made with the lab flag, can the sink be reached (iOS: over the LAN; Android: through `adb reverse`). Each check is independent
 * so one failure does not hide the others. They change nothing on the device except Android's temporary `adb reverse`, removed after.
 */
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { ANDROID_LAB_PORT, reverseLabSink } from './android-lab.ts';
import { LabSink } from './core/metrics/lab/sink.ts';
import { labHostUrl, labSupportProblem, lanAddress } from './core/metrics/lab/support.ts';

import { versionProblems } from './compat.ts';
import { packageManager } from './init.ts';

export type LabCheck = { label: string; ok: boolean; detail: string };

/** `ios/Pods` carries `PERFKIT_LAB` in a target config only when `PERFKIT_LAB=1 pod install` ran (the podspec adds the Swift condition). */
export function labFlagProblem(root: string): string | undefined {
  const pods = join(root, 'ios', 'Pods');
  if (!existsSync(pods)) return 'ios/Pods not found: run perfkit-cli build ios (it runs pod install with PERFKIT_LAB=1).';
  const dirs = [join(pods, 'Target Support Files', 'MargeloAnalyticsNative'), join(pods, 'Target Support Files', 'margelo-analytics-sdk')];
  for (const d of dirs) {
    if (!existsSync(d)) continue;
    for (const f of readdirSync(d)) if (f.endsWith('.xcconfig') && /PERFKIT_LAB\b/.test(readFileSync(join(d, f), 'utf8'))) return undefined;
    return 'the installed pods were not built with the lab flag: run perfkit-cli build ios (pod install with PERFKIT_LAB=1).';
  }
  return 'the perfkit-sdk native pod is not in ios/Pods: run perfkit-cli build ios.';
}

/** Starts a sink, pings it on the Mac's LAN address (the address the phone would use). The device side is only provable during a run. */
export async function sinkProblem(addr: string | undefined, mkSink: () => LabSink = () => new LabSink(), fetchFn: typeof fetch = fetch): Promise<string | undefined> {
  if (!addr) return 'no network address for this Mac: connect to Wi-Fi so the phone can reach the sink.';
  const sink = mkSink();
  try {
    const url = labHostUrl(addr, await sink.listen(0));
    const res = await fetchFn(`${url}/lab/ping`, { method: 'POST', body: '{}', signal: AbortSignal.timeout(3000) });
    return res.ok ? undefined : `sink at ${url} answered ${res.status}.`;
  } catch (e) {
    return `sink not reachable on ${addr} (${(e as Error).message}): check the firewall allows incoming connections for node.`;
  } finally {
    await sink.close().catch(() => {});
  }
}

/** Newest release APK `perfkit-cli build android` leaves under the project's gradle outputs, if any. */
export function builtApk(root: string): string | undefined {
  const dir = join(root, 'android', 'app', 'build', 'outputs', 'apk', 'release');
  try {
    return readdirSync(dir).filter((f) => f.endsWith('.apk')).map((f) => join(dir, f)).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
  } catch {
    return undefined;
  }
}

/** True when the APK's dex carries the `PERFKIT_LAB` BuildConfig field name (best effort: a minified release can strip it). */
export const apkHasLabFlag = (apk: string): boolean => {
  try {
    return Number(execFileSync('sh', ['-c', 'unzip -p "$0" "classes*.dex" | grep -a -c PERFKIT_LAB', apk], { encoding: 'utf8', maxBuffer: 1024 * 1024 }).trim()) > 0;
  } catch {
    return false;
  }
};

/** The Android build carries the lab flag: look in the release APK the build left (`perfkit-cli build android` passes the init script that adds it). */
export function androidFlagProblem(root: string, hasFlag: (apk: string) => boolean = apkHasLabFlag): string | undefined {
  const apk = builtApk(root);
  if (!apk) return 'no release APK under android/app/build/outputs/apk/release: run perfkit-cli build android.';
  return hasFlag(apk) ? undefined : 'the built APK has no PERFKIT_LAB in its BuildConfig: run perfkit-cli build android (its init script adds the flag; a minified release must keep BuildConfig).';
}

export type AdbRun = (args: string[]) => string;
/** The ping must not block this process: the sink it talks to runs in it. */
export type AdbRunAsync = (args: string[]) => Promise<string>;
const defaultAdb: AdbRun = (args) => execFileSync('adb', args, { encoding: 'utf8', timeout: 10_000 });
const defaultAdbAsync: AdbRunAsync = async (args) => (await promisify(execFile)('adb', args, { encoding: 'utf8', timeout: 15_000 })).stdout;

/**
 * The shell line that POSTs to the sink from the device itself, through the reverse. toybox `nc` quits as soon as its stdin ends, before it
 * reads the reply, so the request is written from a subshell that holds the pipe open for 2 s (`-w` bounds the wait).
 */
export const devicePingCommand = (): string =>
  `(printf 'POST /lab/ping HTTP/1.0\\r\\nContent-Length: 2\\r\\n\\r\\n{}'; sleep 2) | toybox nc -w 5 127.0.0.1 ${ANDROID_LAB_PORT}`;

/**
 * Sets up the `adb reverse` to a throwaway sink on this Mac and pings it from the device, which proves the whole path the app uses
 * (device 127.0.0.1:<lab port> -> USB -> sink). Removes the reverse again. Where the device has no `nc` the reverse alone is reported.
 */
export async function adbSinkProblem(serial: string, mkSink: () => LabSink = () => new LabSink(), adb: AdbRun = defaultAdb, shell: AdbRunAsync = defaultAdbAsync): Promise<{ problem?: string; detail: string }> {
  const sink = mkSink();
  let undo: (() => void) | undefined;
  try {
    const port = await sink.listen(0);
    undo = reverseLabSink(serial, port, (a) => void adb(a));
    const list = adb(['-s', serial, 'reverse', '--list']);
    if (!list.includes(`tcp:${ANDROID_LAB_PORT}`)) return { problem: `adb reverse tcp:${ANDROID_LAB_PORT} did not stick on ${serial} (adb reverse --list: ${list.trim() || 'empty'}).`, detail: '' };
    let reply = '';
    try {
      reply = await shell(['-s', serial, 'shell', devicePingCommand()]);
    } catch (e) {
      return { detail: `adb reverse tcp:${ANDROID_LAB_PORT} works; the end-to-end ping needs \`nc\` on the device (${(e as Error).message.split('\n')[0]})` };
    }
    return /"th"\s*:/.test(reply) ? { detail: `device 127.0.0.1:${ANDROID_LAB_PORT} reaches the sink through adb reverse (removed again)` } : { problem: `adb reverse is set up but the device got no reply from the sink (${reply.trim().slice(0, 80) || 'empty'}).`, detail: '' };
  } catch (e) {
    return { problem: `adb reverse failed: ${(e as Error).message.split('\n')[0]}. Check \`adb devices\` lists ${serial} as authorized.`, detail: '' };
  } finally {
    undo?.();
    await sink.close().catch(() => {});
  }
}

/** Android: the lab checks for one adb device. */
export async function androidLabChecks(root: string, serial: string, deps: { adb?: AdbRun; shell?: AdbRunAsync; hasFlag?: (apk: string) => boolean; mkSink?: () => LabSink } = {}): Promise<LabCheck[]> {
  const sdk = labSupportProblem(root, 'android');
  const flag = androidFlagProblem(root, deps.hasFlag);
  const sink = await adbSinkProblem(serial, deps.mkSink, deps.adb, deps.shell);
  return [
    { label: 'lab: SDK installed', ok: !sdk, detail: sdk ?? 'margelo-analytics-sdk with lab mode' },
    { label: 'lab: flag in build', ok: !flag, detail: flag ?? 'PERFKIT_LAB compiled into the release APK' },
    { label: 'lab: sink + adb reverse', ok: !sink.problem, detail: sink.problem ?? sink.detail },
    initCheck(root),
    versionCheck(root),
  ];
}

const SKIP_DIRS = new Set(['node_modules', 'ios', 'android', '.git', '.perfkit', 'dist', 'build', 'Pods', '.expo']);

/** True when some app source file calls `PerformanceAnalytics.init(`: without it the SDK never starts and no lab samples arrive. */
export function callsAnalyticsInit(root: string, depth = 4): boolean {
  const walk = (dir: string, d: number): boolean => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return false;
    }
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (d > 0 && !SKIP_DIRS.has(e.name) && !e.name.startsWith('.') && walk(p, d - 1)) return true;
      } else if (/\.(tsx?|jsx?|mjs|cjs)$/.test(e.name) && !/\.(test|spec|perf)\./.test(e.name)) {
        try {
          if (/PerformanceAnalytics\s*\.\s*init\s*\(/.test(readFileSync(p, 'utf8'))) return true;
        } catch {
          // unreadable file: skip
        }
      }
    }
    return false;
  };
  return walk(root, depth);
}

const INIT_FIX = "no source file calls PerformanceAnalytics.init(...): the SDK never starts and no lab samples arrive. Add to the app's entry file: import { PerformanceAnalytics } from 'margelo-analytics-sdk'; PerformanceAnalytics.init({ ... });";
export const initCheck = (root: string, has: (root: string) => boolean = callsAnalyticsInit): LabCheck => ({ label: 'lab: SDK init call', ok: has(root), detail: has(root) ? 'PerformanceAnalytics.init(...) found in the app sources' : INIT_FIX });

export async function labChecks(root: string, kind: 'ios-device' | 'ios-simulator'): Promise<LabCheck[]> {
  const sdk = labSupportProblem(root);
  const flag = labFlagProblem(root);
  const sink = await sinkProblem(kind === 'ios-simulator' ? '127.0.0.1' : lanAddress());
  return [
    { label: 'lab: SDK installed', ok: !sdk, detail: sdk ?? 'margelo-analytics-sdk with lab mode' },
    { label: 'lab: flag in build', ok: !flag, detail: flag ?? 'PERFKIT_LAB compiled in' },
    { label: 'lab: sink reachable', ok: !sink, detail: sink ?? (kind === 'ios-device' ? 'answers on this Mac\'s LAN address (the phone must be on the same network)' : 'answers on localhost') },
    initCheck(root),
    versionCheck(root),
  ];
}

/** Doctor: the installed e2e / @e2e-dev/mobile / @e2e-dev/core fit each other and perfkit-cli. */
export function versionCheck(root: string): LabCheck {
  const p = versionProblems(root, packageManager(root))[0];
  return { label: 'e2e versions', ok: !p, detail: p ? `${p.problem.replace(/\n\s*/g, '; ')}. Fix: ${p.fix}` : 'e2e, @e2e-dev/mobile and @e2e-dev/core fit each other' };
}

export const renderLabChecks = (checks: LabCheck[]): string => ['', ...checks.map((c) => `  ${c.ok ? 'ok  ' : 'FAIL'} ${c.label.padEnd(20)} ${c.detail}`)].join('\n');
