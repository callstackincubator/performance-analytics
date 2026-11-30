/**
 * Shell half of `perf.environment()`: wraps a suite's run in the Android apply -> restore lifecycle (env-run.ts `withEnvironment`),
 * or the iOS device controls (env-ios-run.ts) plus a printed checklist for what perfkit-cli cannot set. Decisions live in environment.ts.
 */
import { join } from 'node:path';
import type { EnvResult } from './env-run.ts';
import { withEnvironment } from './env-run.ts';
import { applyIosEnvironment, resolveIosApp } from './env-ios-run.ts';
import { assess, failureMessage, iosChecklist, resolveEnforce, toIosWanted, toWanted, type EnvironmentConfig } from './environment.ts';

export type EnvTarget = { platform?: string; kind?: string; id?: string; appId?: string };

/** What `onEnvironment` receives: the resolved enforce, the apply results, and why there are none (iOS, no device). */
export type EnvironmentOutcome = { cfg: EnvironmentConfig; enforce: 'warn' | 'fail'; results: EnvResult[]; note?: string };

type Deps = { withEnvironment: typeof withEnvironment; applyIos: typeof applyIosEnvironment; resolveIosApp: typeof resolveIosApp; log: (m: string) => void; env: Record<string, string | undefined>; onEnvironment?: (o: EnvironmentOutcome) => void };
const defaults = (): Deps => ({ withEnvironment, applyIos: applyIosEnvironment, resolveIosApp, log: (m) => console.warn(m), env: process.env });

/**
 * Runs `fn` inside the declared environment. No config -> just `fn`. Android -> apply, enforce, `fn`, restore (also on failure and
 * SIGINT/SIGTERM). iOS device -> apply otherApps/install over devicectl (nothing to restore), enforce them like Android, print the checklist for what neither can read (offline, airplane, Do Not Disturb: never a failure); screen, lowPower and network 'online' are read back from the app by perf.ts (`iosInAppResults`) and run `fn`; iOS simulators are ignored. Anything else -> a warning and `fn`.
 * Throws the failure from `fn`, or the enforce failure (after restoring) when enforce is 'fail'.
 */
export async function runInEnvironment<T>(cfg: EnvironmentConfig | undefined, target: EnvTarget | undefined, outRoot: string, fn: () => Promise<T>, deps: Partial<Deps> = {}): Promise<T> {
  const d = { ...defaults(), ...deps };
  if (!cfg) return fn();
  const enforce = resolveEnforce(cfg.enforce, d.env);
  if (target?.platform === 'ios') {
    if (target.kind === 'simulator') {
      d.onEnvironment?.({ cfg, enforce, results: [], note: 'iOS simulators have no device environment to set' });
      d.log('perfkit-cli environment: iOS simulators have no device environment to set; ignoring perf.environment().');
      return fn();
    }
    const items = iosChecklist(cfg);
    if (items.length) d.log(`perfkit-cli environment: perfkit-cli cannot set these on iOS, confirm each by hand before measuring:\n${items.map((i) => `  [ ] ${i}`).join('\n')}`);
    // a phone defaults to 'keep': clear-data is uninstall + reinstall, which resets the developer-profile trust on the phone every run
    const install = cfg.install ?? 'keep';
    if (cfg.install === undefined) d.log("perfkit-cli environment: iOS device: install defaults to 'keep' (the installed build and its app data stay between runs; clear-data would uninstall the app and reset the developer-profile trust). Set install: 'clear-data' to reinstall every run.");
    const wantsInstall = install !== 'keep';
    if (!target.id || (!cfg.otherApps && !wantsInstall)) {
      d.onEnvironment?.({ cfg, enforce, results: [], note: target.id ? 'iOS: no devicectl option to apply (screen, lowPower and network are set or read back in the app once it runs)' : 'no iOS device id known for this run' });
      return fn();
    }
    const app = wantsInstall ? await d.resolveIosApp({ app: cfg.app, root: outRoot, appId: target.appId }) : undefined;
    const results = await d.applyIos({ udid: target.id, wanted: toIosWanted({ ...cfg, install }, target.appId, app) });
    d.onEnvironment?.({ cfg, enforce, results });
    const { problems, applied } = assess(results);
    if (applied.length) d.log(`perfkit-cli environment: ${applied.join('; ')}`);
    if (problems.length) {
      if (enforce === 'fail') throw new Error(failureMessage(problems));
      d.log(`perfkit-cli environment: warning, measuring anyway (enforce: 'warn'):\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    }
    return fn();
  }
  if (target?.platform !== 'android' || !target.id) {
    d.onEnvironment?.({ cfg, enforce, results: [], note: 'no device known for this run' });
    d.log(`perfkit-cli environment: no device known for this run (platform ${target?.platform ?? 'unknown'}); perf.environment() is not applied.`);
    return fn();
  }
  const r = await d.withEnvironment({ serial: target.id, wanted: toWanted(cfg, target.appId), outDir: join(outRoot, '.perfkit', 'env', target.id) }, async (results: EnvResult[]) => {
    d.onEnvironment?.({ cfg, enforce, results });
    const { problems, applied } = assess(results);
    if (applied.length) d.log(`perfkit-cli environment: ${applied.join('; ')}`);
    if (problems.length) {
      if (enforce === 'fail') throw new Error(failureMessage(problems));
      d.log(`perfkit-cli environment: warning, measuring anyway (enforce: 'warn'):\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    }
    return fn();
  });
  const bad = r.restore.filter((x) => x.status === 'failed');
  if (bad.length) d.log(`perfkit-cli environment: restore failed for ${bad.map((x) => `${x.option} (${x.error})`).join(', ')}; run 'perfkit-cli env restore --device ${target.id}'.`);
  if (r.error !== undefined) throw r.error;
  return r.value as T;
}
