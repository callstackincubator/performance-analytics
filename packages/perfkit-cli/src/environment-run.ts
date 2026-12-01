/**
 * Shell half of `perf.environment()`: wraps a suite's run in the Android apply -> restore lifecycle (env-run.ts `withEnvironment`),
 * or the iOS device controls (env-ios-run.ts) plus a printed checklist for what perfkit-cli cannot set. Decisions live in environment.ts.
 */
import { join } from 'node:path';
import * as clack from '@clack/prompts';
import type { EnvResult } from './env-run.ts';
import { withEnvironment } from './env-run.ts';
import { applyIosEnvironment, resolveIosApp } from './env-ios-run.ts';
import { assess, failureMessage, resolveEnforce, toIosWanted, toWanted, type EnvironmentConfig } from './environment.ts';
import { planEnvironment, renderPlan, targetKindOf, TARGET_LABEL, unsupportedProblems, type EnvTargetKind, type PlanLine } from './environment-capabilities.ts';

export type EnvTarget = { platform?: string; kind?: string; id?: string; appId?: string };

/** What `onEnvironment` receives: the resolved enforce, the target kind and plan (3.7), the apply results, and why there is no plan (no device known). */
export type EnvironmentOutcome = { cfg: EnvironmentConfig; enforce: 'warn' | 'fail'; kind?: EnvTargetKind; plan: PlanLine[]; results: EnvResult[]; note?: string };

type Deps = { withEnvironment: typeof withEnvironment; applyIos: typeof applyIosEnvironment; resolveIosApp: typeof resolveIosApp; log: (m: string) => void; env: Record<string, string | undefined>; onEnvironment?: (o: EnvironmentOutcome) => void };
const defaults = (): Deps => ({ withEnvironment, applyIos: applyIosEnvironment, resolveIosApp, log: (m) => clack.log.message(m), env: process.env });

/**
 * Runs `fn` inside the declared environment. No config -> just `fn`. Otherwise prints the plan (environment-capabilities.ts) first, and
 * warns about `unsupported` options (fails under `enforce: 'fail'`, before anything is touched). Then: Android device or emulator -> apply, enforce, `fn`, restore (also on failure and
 * SIGINT/SIGTERM). iPhone -> apply otherApps/install over devicectl (nothing to restore) and enforce them like Android; screen, cooldown, lowPower and network 'online' are
 * set or read back in the app by perf.ts (`iosInAppResults`, measure-prep.ts); manual steps are the plan's `checklist` lines (never a failure). iOS simulators -> every option is `unsupported`.
 * Unknown target -> a warning and `fn`. Throws the failure from `fn`, or the enforce failure (after restoring) when enforce is 'fail'.
 */
export async function runInEnvironment<T>(cfg: EnvironmentConfig | undefined, target: EnvTarget | undefined, outRoot: string, fn: () => Promise<T>, deps: Partial<Deps> = {}): Promise<T> {
  const d = { ...defaults(), ...deps };
  if (!cfg) return fn();
  const enforce = resolveEnforce(cfg.enforce, d.env);
  const kind = targetKindOf(target);
  if (!kind) {
    d.onEnvironment?.({ cfg, enforce, plan: [], results: [], note: 'no device known for this run' });
    d.log(`perfkit-cli environment: no device known for this run (platform ${target?.platform ?? 'unknown'}); perf.environment() is not applied.`);
    return fn();
  }
  const plan = planEnvironment(cfg, kind);
  d.log(renderPlan(plan, kind, Boolean(process.stdout.isTTY) && !process.env.NO_COLOR));
  const unsupported = unsupportedProblems(plan, kind);
  if (unsupported.length) {
    d.onEnvironment?.({ cfg, enforce, kind, plan, results: [] });
    if (enforce === 'fail') throw new Error(failureMessage(unsupported));
    d.log(`Environment warning, unsupported options are ignored (enforce: 'warn'):\n${unsupported.map((p) => `  - ${p}`).join('\n')}`);
  }
  if (kind === 'ios-simulator') {
    d.onEnvironment?.({ cfg, enforce, kind, plan, results: [] });
    return fn();
  }
  const report = (results: EnvResult[]) => {
    d.onEnvironment?.({ cfg, enforce, kind, plan, results });
    const { problems, applied } = assess(results, plan);
    if (applied.length && !problems.length) d.log(`Environment ready: ${applied.length} setting${applied.length === 1 ? '' : 's'} applied or verified`);
    if (problems.length) {
      if (enforce === 'fail') throw new Error(failureMessage(problems));
      d.log(`Environment warning, measuring anyway (enforce: 'warn'):\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    }
  };
  if (kind === 'ios-device') {
    // a phone defaults to 'keep': clear-data is uninstall + reinstall, which resets the developer-profile trust on the phone every run
    const install = cfg.install ?? 'keep';
    if (cfg.install === undefined) d.log("perfkit-cli environment: iOS device: install defaults to 'keep' (the installed build and its app data stay between runs; clear-data would uninstall the app and reset the developer-profile trust). Set install: 'clear-data' to reinstall every run.");
    const wantsInstall = install !== 'keep';
    if (!target?.id || (!cfg.otherApps && !wantsInstall)) {
      d.onEnvironment?.({ cfg, enforce, kind, plan, results: [], note: target?.id ? undefined : 'no iOS device id known for this run' });
      return fn();
    }
    const app = wantsInstall ? await d.resolveIosApp({ app: cfg.app, root: outRoot, appId: target.appId }) : undefined;
    report(await d.applyIos({ udid: target.id, wanted: toIosWanted({ ...cfg, install }, target.appId, app) }));
    return fn();
  }
  if (!target?.id) {
    d.onEnvironment?.({ cfg, enforce, kind, plan, results: [], note: 'no device id known for this run' });
    d.log(`perfkit-cli environment: no device id known for this ${TARGET_LABEL[kind]}; perf.environment() is not applied.`);
    return fn();
  }
  const r = await d.withEnvironment({ serial: target.id, wanted: toWanted(cfg, target.appId), outDir: join(outRoot, '.perfkit', 'env', target.id) }, async (results: EnvResult[]) => {
    report(results);
    return fn();
  });
  const bad = r.restore.filter((x) => x.status === 'failed');
  if (bad.length) d.log(`perfkit-cli environment: restore failed for ${bad.map((x) => `${x.option} (${x.error})`).join(', ')}; run 'perfkit-cli env restore --device ${target.id}'.`);
  if (r.error !== undefined) throw r.error;
  return r.value as T;
}
