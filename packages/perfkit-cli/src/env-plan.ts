/**
 * `perfkit-cli env plan <file.perf.ts> --platform ios|android [--target device|simulator|emulator]`: the start-of-run plan from the
 * same capability table, without building or running anything. The file is loaded in registration-only mode (as `perfkit-cli mocks`
 * does); each test's effective `perf.environment()` for the platform is planned.
 */
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { collected } from './collect.ts';
import type { EnvironmentConfig } from './environment.ts';
import { distinctReferences, referenceStatusLines, referenceOf, type DeviceInput, type ReferenceSpec, type RunDevice } from './reference-device.ts';
import { planEnvironment, renderPlan, targetKindOf, type EnvTargetKind } from './environment-capabilities.ts';

export type PlannedTest = { title: string; environment: EnvironmentConfig | undefined; /** `perf.device` for the platform. */ reference?: ReferenceSpec };

/** One plan block per test, identical plans folded under a shared heading. Pure. */
export function renderEnvPlans(tests: PlannedTest[], kind: EnvTargetKind, devices: readonly RunDevice[] = [], platform: 'ios' | 'android' = kind.startsWith('android') ? 'android' : 'ios'): string {
  if (!tests.length) return 'no perf() tests in this file';
  const groups = new Map<string, string[]>();
  for (const t of tests) {
    const text = t.environment ? renderPlan(planEnvironment(t.environment, kind), kind) : `Environment (${kind}): no perf.environment() declared`;
    groups.set(text, [...(groups.get(text) ?? []), t.title]);
  }
  const notes = ["Scopes only: defaults from perfReporter({ environment }) in e2e.config.ts are layered on top at run time.", "Unsupported options warn, and fail under enforce: 'fail' (the default with CI)."];
  const reference = referenceStatusLines(distinctReferences(tests.map((t) => ({ title: t.title, devices: t.reference ? { [platform]: t.reference } as DeviceInput : undefined })), platform), devices);
  return [...[...groups].map(([text, titles]) => `${titles.map((t) => `# ${t}`).join('\n')}\n${text}`), reference.join('\n'), notes.join('\n')].join('\n\n');
}

/** Loads one contract file with perf() in registration-only mode and returns its tests' effective environment for `platform`. */
export async function loadPlannedTests(file: string, platform: 'ios' | 'android'): Promise<PlannedTest[]> {
  if (!existsSync(file)) throw new Error(`no such file: ${file}`);
  process.env.PERF_COLLECT_ONLY = '1';
  (await import('./ts-esm.ts')).treatProjectTsAsEsm();
  const before = collected.length;
  const emitWarning = process.emitWarning.bind(process) as (...a: unknown[]) => void;
  process.emitWarning = ((w: unknown, ...a: unknown[]) => {
    const code = (a[0] as { code?: string } | undefined)?.code ?? a[1];
    if (code === 'MODULE_TYPELESS_PACKAGE_JSON' || (w as { code?: string })?.code === 'MODULE_TYPELESS_PACKAGE_JSON') return;
    emitWarning(w, ...a);
  }) as typeof process.emitWarning;
  try {
    await import(`${pathToFileURL(file).href}?plan=${Date.now()}-${before}`); // a fresh module each call, so the file registers again
  } finally {
    process.emitWarning = emitWarning as typeof process.emitWarning;
  }
  return collected.slice(before).map((c) => ({ title: c.title, environment: c.environment?.[platform], ...(referenceOf(c, platform) ? { reference: referenceOf(c, platform) } : {}) }));
}

/** `devices`: the connected devices of this platform and kind, to say whether each is the reference device. */
export async function envPlanFromFile(file: string, platform: 'ios' | 'android', target: 'device' | 'simulator' | 'emulator', devices: readonly RunDevice[] = []): Promise<string> {
  const kind = targetKindOf({ platform, kind: target })!;
  return renderEnvPlans(await loadPlannedTests(file, platform), kind, devices, platform);
}
