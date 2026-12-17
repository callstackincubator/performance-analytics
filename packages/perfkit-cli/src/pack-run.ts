/**
 * `perfkit-cli packed`: runs a test package (pack.ts) on the phone connected to this machine. `npm start` in the package calls it.
 *
 * Whoever started it may only get files back, so everything about the outcome is in `<out>/result.json`, a failure to compare included.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { PackedArgs } from './args.ts';
import { CompareError, type CompareSummary, type TestOutcome } from './compare.ts';
import { compareTarget, runCompare } from './compare-run.ts';
import { installArtifact, lostDevice, verifyInstalled, type Artifact } from './compare-device.ts';
import { runInstalledApp } from './installed-app.ts';
import { PACK_FILE, type PackInfo } from './pack.ts';
import { loadAllContracts } from './manifest.ts';
import { readReports, resolveDevice, runCli, tail } from './run-child.ts';
import { checkSmoke, type SmokeResult } from './smoke-check.ts';

export const RESULT_FILE = 'result.json';

export type PackedResult = {
  schema: 1;
  kind: PackInfo['kind'];
  /** `ok`: no regression, or the smoke test passed. `error`: there is no verdict, `error` says why. */
  outcome: 'ok' | 'regression' | 'error';
  error?: string;
  /** `device`: adb lost the device, so the setup failed rather than the app, and running again could work. */
  cause?: 'device';
  perfkitCli: string;
  startedAt: string;
  durationMs: number;
  summary?: CompareSummary;
  /** With `error`, when the compare ran its tests but none could be compared: how each one failed. A verdict has them in `summary.tests`. */
  tests?: TestOutcome[];
  smoke?: SmokeResult;
};

/** 0 = ok, 1 = regression, 2 = no verdict: the same as `perfkit-cli compare`. */
export const exitCodeOf = (r: Pick<PackedResult, 'outcome'>): number => ({ ok: 0, regression: 1, error: 2 })[r.outcome];

export function readPackInfo(root: string): PackInfo {
  const file = join(root, PACK_FILE);
  if (!existsSync(file)) throw new Error(`${root} is not a test package (no ${PACK_FILE}): make one with perfkit-cli pack`);
  return JSON.parse(readFileSync(file, 'utf8')) as PackInfo;
}

type Outcome = Pick<PackedResult, 'outcome' | 'error' | 'cause' | 'summary' | 'tests' | 'smoke'>;

/** A run that stopped with an error, and whether it was adb losing the device. */
export function errorOutcome(e: unknown): Outcome {
  const error = e instanceof Error ? e.message : String(e);
  const tests = e instanceof CompareError ? e.tests : undefined;
  return { outcome: 'error', error, ...(lostDevice(error) ? { cause: 'device' as const } : {}), ...(tests ? { tests } : {}) };
}

async function compare(root: string, info: PackInfo, device: string): Promise<Outcome> {
  const apps = { base: 'apps/base.apk', head: 'apps/head.apk', builtFrom: { base: info.base!, head: info.head } };
  const { summary, text } = await runCompare({ platform: info.platform, filters: [], apps, device, json: false, rebuild: false, cleanup: false }, root);
  console.log(text.join('\n'));
  return { outcome: summary.verdict, summary };
}

async function smoke(root: string, info: PackInfo, deviceName: string, reports: string, out: string): Promise<Outcome> {
  const { target, configText } = compareTarget(root, info.platform, {});
  const resolved = await resolveDevice(root, info.platform, deviceName);
  const app: Artifact = { platform: info.platform, paths: [join(root, 'apps/head.apk')] };
  installArtifact(resolved.device, info.appId, app);
  verifyInstalled(resolved.device, info.appId, app);
  const contracts = await loadAllContracts(root);
  delete process.env.PERF_COLLECT_ONLY;
  const files = [...new Set(contracts.flatMap((t) => (t.file ? [t.file] : [])))];
  const onDevice = runInstalledApp(root, configText, resolved);
  const logFile = join(out, 'run.log');
  const exitStatus = await runCli(['run', ...files, '--target', target, ...onDevice.args], { cwd: root, env: { PERFKIT_REPORT_DIR: reports, ...onDevice.env }, logFile }).finally(onDevice.remove);
  const result = checkSmoke(readReports(reports), { exitStatus, expectedTests: contracts.length });
  for (const b of result.budgetFailures) console.log(`budget breached (not a setup problem): ${b}`);
  return { outcome: result.ok ? 'ok' : 'error', smoke: result, ...(result.ok ? {} : { error: `${result.problems.join('\n')}\nlast lines of the run:\n${tail(logFile)}` }) };
}

export async function runPacked(args: PackedArgs, root: string): Promise<PackedResult> {
  const info = readPackInfo(root);
  const out = resolve(args.out);
  const reports = join(out, 'reports');
  mkdirSync(reports, { recursive: true });
  process.env.PERFKIT_REPORT_DIR = reports;
  const started = new Date();
  const outcome = await (info.kind === 'compare' ? compare(root, info, args.device) : smoke(root, info, args.device, reports, out)).catch(errorOutcome);
  const result: PackedResult = { schema: 1, kind: info.kind, ...outcome, perfkitCli: info.perfkitCli, startedAt: started.toISOString(), durationMs: Date.now() - started.getTime() };
  const e2eOutput = join(root, '.e2e');
  if (existsSync(e2eOutput)) cpSync(e2eOutput, join(out, 'e2e'), { recursive: true });
  writeFileSync(join(out, RESULT_FILE), JSON.stringify(result, null, 2) + '\n');
  return result;
}
