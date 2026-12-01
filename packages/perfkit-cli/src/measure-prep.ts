/**
 * What happens once per run, before the first measured loop of an iOS or Android lab test (tickets 3.6 and 4.4): the opt-in cooldown wait, then the
 * "before" snapshot and the in-app environment checks. Pure over its deps so the wait / timeout / enforce rules are unit-tested with
 * a fake thermal source and clock; perf.ts wires the real ones. `ensure()` is idempotent: measure() calls it before every loop, and
 * only the first call per run does anything, so nothing ever waits between iterations or between measures.
 */
import { assess, cooldownTimeoutMs, failureMessage, iosInAppResults, resolveEnforce, type EnvironmentConfig } from './environment.ts';
import type { EnvResult } from './env-run.ts';
import { planEnvironment, type EnvTargetKind } from './environment-capabilities.ts';
import { cooldownProblem, thermalNameOn, waitForNominal, type CooldownRecord, type LabPlatform, type LabWireState } from './core/metrics/lab/state.ts';

export type PrepDeps = {
  thermal: () => { value: number; at: number } | undefined;
  snapshot: (tag: string) => Promise<LabWireState | undefined>;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  log: (m: string) => void;
  /** A physical iPhone: the in-app environment checks apply (simulators ignore perf.environment). */
  iosDevice: boolean;
  /** The thermal scale the app reports (iOS `ProcessInfo` or Android `PowerManager`). */
  platform?: LabPlatform;
  /** Cooldown applies: a physical iPhone or any Android target (not an iOS simulator). Defaults to `iosDevice`. */
  cooldownDevice?: boolean;
  cfg: EnvironmentConfig | undefined;
  /** The target kind, so `assess` names a read-only option `checked ok` instead of `set`. */
  kind?: EnvTargetKind;
  /** The environment results the report records; the in-app results are appended. Undefined without a perf.environment(). */
  results: EnvResult[] | undefined;
  env?: Record<string, string | undefined>;
};

export class MeasuringPrep {
  cooldown?: CooldownRecord;
  before?: LabWireState;
  private done = false;
  private readonly d: PrepDeps;
  constructor(d: PrepDeps) {
    this.d = d;
  }

  /** Throws (before anything is measured) when the cooldown or an environment option fails under `enforce: 'fail'`. */
  async ensure(): Promise<void> {
    if (this.done) return;
    this.done = true;
    const d = this.d;
    const enforce = resolveEnforce(d.cfg?.enforce, d.env);
    const wait = (d.cooldownDevice ?? d.iosDevice) ? cooldownTimeoutMs(d.cfg) : undefined;
    const platform = d.platform ?? 'ios';
    if (wait !== undefined) {
      this.cooldown = await waitForNominal(wait, { read: d.thermal, now: d.now, sleep: d.sleep, name: (n) => thermalNameOn(platform, n), progress: (m) => d.log(`perfkit-cli environment: ${m}`) });
      const problem = cooldownProblem(this.cooldown);
      if (problem && enforce === 'fail') throw new Error(`perfkit-cli environment: ${problem}, not measuring (enforce: 'fail'). Use perf.environment({ enforce: 'warn' }) to measure anyway.`);
      if (problem) d.log(`perfkit-cli environment: warning, measuring anyway (enforce: 'warn'): ${problem}`);
      else if (this.cooldown.waitedMs > 0) d.log(`perfkit-cli environment: cooled ${this.cooldown.startState} → ${this.cooldown.endState} in ${Math.round(this.cooldown.waitedMs / 1000)} s`);
    }
    this.before = await d.snapshot('before');
    if (d.iosDevice && d.cfg && d.results) {
      const results = iosInAppResults(d.cfg, this.before);
      if (!results.length) return;
      d.results.push(...results);
      const { problems, applied } = assess(results, d.kind ? planEnvironment(d.cfg, d.kind) : undefined);
      if (applied.length) d.log(`perfkit-cli environment: ${applied.join('; ')}`);
      if (problems.length) {
        if (enforce === 'fail') throw new Error(failureMessage(problems));
        d.log(`perfkit-cli environment: warning, measuring anyway (enforce: 'warn'):\n${problems.map((x) => `  - ${x}`).join('\n')}`);
      }
    }
  }
}
