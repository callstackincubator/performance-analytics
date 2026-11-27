/**
 * Doctor's lab-mode checks (iOS CPU/RAM stream from the app to a sink on this Mac): is the SDK installed, was the build made
 * with the lab flag, can the sink be reached. Read-only; each check is independent so one failure does not hide the others.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { LabSink } from './core/metrics/lab/sink.ts';
import { labHostUrl, labSupportProblem, lanAddress } from './core/metrics/lab/support.ts';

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

export async function labChecks(root: string, kind: 'ios-device' | 'ios-simulator'): Promise<LabCheck[]> {
  const sdk = labSupportProblem(root);
  const flag = labFlagProblem(root);
  const sink = await sinkProblem(kind === 'ios-simulator' ? '127.0.0.1' : lanAddress());
  return [
    { label: 'lab: SDK installed', ok: !sdk, detail: sdk ?? 'margelo-analytics-sdk with lab mode' },
    { label: 'lab: flag in build', ok: !flag, detail: flag ?? 'PERFKIT_LAB compiled in' },
    { label: 'lab: sink reachable', ok: !sink, detail: sink ?? (kind === 'ios-device' ? 'answers on this Mac\'s LAN address (the phone must be on the same network)' : 'answers on localhost') },
  ];
}

export const renderLabChecks = (checks: LabCheck[]): string => ['', ...checks.map((c) => `  ${c.ok ? 'ok  ' : 'FAIL'} ${c.label.padEnd(20)} ${c.detail}`)].join('\n');
