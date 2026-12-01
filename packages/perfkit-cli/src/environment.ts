/**
 * Public `perf.environment()` config, pure half: validation, layering (reporter defaults < file/describe scopes), the enforce
 * rule, the EnvWanted handed to env.ts, the iOS checklist, and turning env-run results into warnings or a failure.
 * No I/O here; environment-run.ts runs it.
 */
import { ENV_OPTIONS, type EnvWanted } from './env.ts';
import type { IosWanted } from './env-ios.ts';
import type { EnvResult } from './env-run.ts';
import { outcomeFor, type PlanLine } from './environment-capabilities.ts';
import { DEFAULT_COOLDOWN_TIMEOUT_MS, type LabWireState } from './core/metrics/lab/state.ts';

export type Enforce = 'auto' | 'warn' | 'fail';

/**
 * What a perf suite declares about the device: the state it must be in. For each option perfkit-cli does the strongest thing the
 * target allows: `set` it (then read it back), else `check` it (and apply `enforce`), else print it as a `checklist` step, else report
 * it `unsupported` (a warning that counts toward `enforce`). Never silent. The `▸` lines below are generated from the capability
 * table (environment-capabilities.ts; `node scripts/sync-env-docs.ts` rewrites them); `perfkit-cli env plan` prints the same per target.
 */
export type EnvironmentConfig = {
  /** The network the device must be in.
   * ▸ 'online': set on Android; check on iPhone; unsupported on iOS simulator
   * ▸ 'offline': set on Android; checklist on iPhone; unsupported on iOS simulator
   * ▸ 'airplane': set on Android; checklist on iPhone; unsupported on iOS simulator */
  network?: 'online' | 'offline' | 'airplane';
  /** Battery saver / Low Power Mode off.
   * ▸ set on Android; check on iPhone; unsupported on iOS simulator */
  lowPower?: 'off';
  /** Keep the screen awake while measuring.
   * ▸ set on Android, iPhone; unsupported on iOS simulator */
  screen?: 'awake';
  /** Do Not Disturb on (`true`) or off (`false`).
   * ▸ true: set on Android; checklist on iPhone; unsupported on iOS simulator
   * ▸ false: set on Android; checklist on iPhone; unsupported on iOS simulator */
  doNotDisturb?: boolean;
  /** Before each test's measured loop (every run of `perf.runs`), wait until the thermal state reads nominal, at most `timeoutMs` (default 120000). Never waits between iterations. On timeout it measures anyway with a warning, or fails under `enforce: 'fail'`. Android needs API 29+.
   * ▸ set on Android, iPhone; unsupported on iOS simulator */
  cooldown?: { timeoutMs?: number };
  /** Close other running apps (the app under test stays).
   * ▸ set on Android, iPhone; unsupported on iOS simulator */
  otherApps?: 'closed';
  /** Default 'clear-data' on Android, 'keep' on an iPhone (clear-data there would reset developer-profile trust). Ignored on a simulator unless declared, then unsupported (except 'keep').
   * ▸ 'keep': set on Android, iPhone, iOS simulator
   * ▸ 'clear-data': set on Android, iPhone; unsupported on iOS simulator
   * ▸ 'fresh': set on Android, iPhone; unsupported on iOS simulator */
  install?: 'keep' | 'clear-data' | 'fresh';
  /** APK for `install: 'fresh'`. */
  apk?: string;
  /** Built `.app` for iOS `install` (default: the newest Release-iphoneos build whose bundle id is the app under test). */
  app?: string;
  /** Default 'auto': 'fail' when the CI env var is set, else 'warn'. Failed checks, failed sets and unsupported options all count. */
  enforce?: Enforce;
};

const ALLOWED: Record<string, readonly unknown[] | 'boolean' | 'string' | 'cooldown'> = {
  network: ['online', 'offline', 'airplane'],
  lowPower: ['off'],
  screen: ['awake'],
  doNotDisturb: 'boolean',
  cooldown: 'cooldown',
  otherApps: ['closed'],
  install: ['keep', 'clear-data', 'fresh'],
  apk: 'string',
  app: 'string',
  enforce: ['auto', 'warn', 'fail'],
};

/** Throws a message naming the bad key and the allowed values. Returns a copy without undefined values. */
export function validateEnvironment(cfg: unknown, fn = 'perf.environment'): EnvironmentConfig {
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) throw new Error(`${fn}({ … }): expected an object, e.g. ${fn}({ network: 'online', screen: 'awake' })`);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(cfg)) {
    const rule = ALLOWED[k];
    if (!rule) throw new Error(`${fn}: unknown option '${k}'. Options: ${Object.keys(ALLOWED).join(', ')}`);
    if (v === undefined) continue;
    if (rule === 'cooldown') {
      const t = (v as { timeoutMs?: unknown } | null)?.timeoutMs;
      const shape = !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).every((x) => x === 'timeoutMs');
      if (!shape || (t !== undefined && !(Number.isInteger(t) && (t as number) > 0))) throw new Error(`${fn}: cooldown must be { timeoutMs?: <positive integer ms> } (default ${DEFAULT_COOLDOWN_TIMEOUT_MS}), got ${JSON.stringify(v)}`);
      out[k] = { ...(t !== undefined ? { timeoutMs: t } : {}) };
      continue;
    }
    const ok = rule === 'boolean' ? typeof v === 'boolean' : rule === 'string' ? typeof v === 'string' && v !== '' : (rule as readonly unknown[]).includes(v);
    if (!ok) throw new Error(`${fn}: ${k} must be ${typeof rule === 'string' ? `a ${rule}` : (rule as readonly unknown[]).map((x) => `'${x}'`).join(' | ')}, got ${JSON.stringify(v)}`);
    out[k] = v;
  }
  return out as EnvironmentConfig;
}

export type EnvPlatform = 'ios' | 'android';
/** The `perf.environment()` argument: every option may be given per platform, `{ install: { ios: 'keep', android: 'clear-data' } }`. */
export type EnvironmentInput = { [K in keyof EnvironmentConfig]: EnvironmentConfig[K] | Partial<Record<EnvPlatform, EnvironmentConfig[K]>> };
const PLATFORMS: readonly EnvPlatform[] = ['ios', 'android'];
const isPerPlatform = (v: unknown): v is Partial<Record<EnvPlatform, unknown>> =>
  !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length > 0 && Object.keys(v).every((k) => (PLATFORMS as readonly string[]).includes(k));

/**
 * `perf.environment({ install: { ios: 'keep', android: 'clear-data' }, network: 'online' })`: any option may be a per-platform
 * object. Returns the platform-independent options and each platform's own; all are validated.
 */
export function splitEnvironment(cfg: unknown, fn = 'perf.environment'): { base: EnvironmentConfig; platforms: Partial<Record<EnvPlatform, EnvironmentConfig>> } {
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) return { base: validateEnvironment(cfg, fn), platforms: {} };
  const base: Record<string, unknown> = {};
  const per: Record<EnvPlatform, Record<string, unknown>> = { ios: {}, android: {} };
  const used = new Set<EnvPlatform>();
  for (const [k, v] of Object.entries(cfg)) {
    if (isPerPlatform(v)) {
      for (const [pl, pv] of Object.entries(v)) {
        per[pl as EnvPlatform][k] = pv;
        used.add(pl as EnvPlatform);
      }
    } else base[k] = v;
  }
  const platforms: Partial<Record<EnvPlatform, EnvironmentConfig>> = {};
  for (const pl of used) platforms[pl] = validateEnvironment(per[pl], `${fn} (${pl})`);
  return { base: validateEnvironment(base, fn), platforms };
}

/** Later layers win per key; undefined layers are skipped. Returns undefined when no layer declared anything. */
export function mergeEnvironment(...layers: (EnvironmentConfig | undefined)[]): EnvironmentConfig | undefined {
  const present = layers.filter((l): l is EnvironmentConfig => !!l);
  return present.length ? Object.assign({}, ...present) : undefined;
}

const falsy = new Set(['', '0', 'false']);
/** 'auto' -> 'fail' when CI is set (and not '', '0', 'false'), else 'warn'. */
export function resolveEnforce(e: Enforce | undefined, env: Record<string, string | undefined> = process.env): 'warn' | 'fail' {
  if (e === 'warn' || e === 'fail') return e;
  const ci = env.CI;
  return ci !== undefined && !falsy.has(ci.toLowerCase()) ? 'fail' : 'warn';
}

/** The Android request: the config plus the install default and the app under test. */
export function toWanted(cfg: EnvironmentConfig, appId?: string): EnvWanted {
  const w: EnvWanted = { appId, install: cfg.install ?? 'clear-data' };
  for (const k of ENV_OPTIONS) if (k !== 'install' && cfg[k] !== undefined) (w as Record<string, unknown>)[k] = cfg[k];
  if (cfg.apk) w.apk = cfg.apk;
  return w;
}

/** The iOS request: otherApps and install (default clear-data), the app under test and the `.app` to reinstall. */
export function toIosWanted(cfg: EnvironmentConfig, appId?: string, app?: string): IosWanted {
  const w: IosWanted = { appId, install: cfg.install ?? 'clear-data' };
  if (cfg.otherApps) w.otherApps = cfg.otherApps;
  if (app) w.app = app;
  return w;
}

/** Milliseconds a cooldown may wait; undefined when none was requested. */
export const cooldownTimeoutMs = (cfg: EnvironmentConfig | undefined): number | undefined => (cfg?.cooldown ? (cfg.cooldown.timeoutMs ?? DEFAULT_COOLDOWN_TIMEOUT_MS) : undefined);

/**
 * iOS options the app reads back (ticket 3.6), from its state snapshot: `screen: 'awake'` (the app was launched with the idle timer
 * switch, and reports it), `lowPower: 'off'` and `network: 'online'` (checked only: neither the app nor the host can set them).
 * `state` is undefined when the app answered no snapshot: every requested option is then skipped, which `assess` counts as a problem.
 */
export function iosInAppResults(cfg: EnvironmentConfig, state: LabWireState | undefined): EnvResult[] {
  const out: EnvResult[] = [];
  const none = 'the app sent no device state to read it back from';
  if (cfg.screen === 'awake') {
    if (!state || state.idleTimerDisabled === undefined) out.push({ option: 'screen', status: 'skipped', before: 'unknown', error: none });
    else if (state.idleTimerDisabled) out.push({ option: 'screen', status: 'applied', before: 'auto-lock as set on the phone', after: 'idle timer disabled (the screen stays awake)', note: 'set by the app at launch, read back from it; the app resets it when it exits' });
    else out.push({ option: 'screen', status: 'failed', before: 'auto-lock as set on the phone', after: 'idle timer enabled', error: 'the app launched with the screen-awake switch but reports its idle timer is still enabled' });
  }
  if (cfg.lowPower === 'off') {
    if (!state) out.push({ option: 'lowPower', status: 'skipped', before: 'unknown', error: none });
    else if (state.lowPower === undefined) out.push({ option: 'lowPower', status: 'skipped', before: 'unknown', error: 'the app did not report Low Power Mode' });
    else if (state.lowPower) out.push({ option: 'lowPower', status: 'failed', before: 'on', error: 'Low Power Mode is on: turn it off in Settings > Battery (it cannot be set from the app or the Mac)' });
    else out.push({ option: 'lowPower', status: 'already-set', before: 'off', after: 'off', note: 'checked in the app' });
  }
  if (cfg.network === 'online') {
    if (!state || state.network === undefined || state.network === 'unknown') out.push({ option: 'network', status: 'skipped', before: 'unknown', error: state ? 'the app did not report a network path' : none });
    else if (state.network === 'none') out.push({ option: 'network', status: 'failed', before: 'none', error: 'the phone has no network path: connect to Wi-Fi (or cellular) and turn Airplane Mode off' });
    else out.push({ option: 'network', status: 'already-set', before: state.network, after: state.network, note: 'checked in the app' });
  }
  return out;
}

export type Assessment = { problems: string[]; applied: string[] };

/**
 * env-run results -> problems (failed, or skipped because it could not be applied) and a one-line-each summary of what held.
 * With the plan, a read-only option says `checked ok` where a changed one says `set`.
 */
export function assess(results: EnvResult[], plan?: PlanLine[]): Assessment {
  const problems: string[] = [];
  const applied: string[] = [];
  for (const r of results) {
    const action = plan?.find((l) => l.option === r.option)?.action ?? 'set';
    const outcome = outcomeFor(action, r.status);
    if (r.status === 'failed') problems.push(`${r.option}: ${action === 'check' ? 'check failed' : 'did not take'}: ${r.error ?? 'unknown error'}`);
    else if (r.status === 'skipped') problems.push(`${r.option}: could not be ${action === 'check' ? 'checked' : 'applied'}: ${r.error ?? 'unknown reason'}`);
    else applied.push(`${r.option}: ${outcome} (${r.after ?? r.before})`);
  }
  return { problems, applied };
}

/** The message `enforce: 'fail'` stops with. */
export function failureMessage(problems: string[]): string {
  return `perfkit-cli environment: ${problems.length} option(s) could not be set up, not measuring (enforce: 'fail'):\n${problems.map((p) => `  - ${p}`).join('\n')}\nUse perf.environment({ enforce: 'warn' }) to measure anyway.`;
}

/** Project-level defaults from `perfReporter({ environment })`; perf() layers the scoped `perf.environment()` over them. */
let projectDefaults: EnvironmentConfig | undefined;
export const setDefaultEnvironment = (cfg: EnvironmentConfig | undefined): void => {
  projectDefaults = cfg === undefined ? undefined : validateEnvironment(cfg, 'perfReporter({ environment })');
};
export const getDefaultEnvironment = (): EnvironmentConfig | undefined => projectDefaults;
