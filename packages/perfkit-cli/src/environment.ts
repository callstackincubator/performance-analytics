/**
 * Public `perf.environment()` config, pure half: validation, layering (reporter defaults < file/describe scopes), the enforce
 * rule, the EnvWanted handed to env.ts, the iOS checklist, and turning env-run results into warnings or a failure.
 * No I/O here; environment-run.ts runs it.
 */
import { ENV_OPTIONS, type EnvWanted } from './env.ts';
import type { IosWanted } from './env-ios.ts';
import type { EnvResult } from './env-run.ts';

export type Enforce = 'auto' | 'warn' | 'fail';

/** What a perf suite declares about the device. Out of scope for now: reboot, cooldown. iOS applies only otherApps and install (devicectl); the rest is a printed checklist. */
export type EnvironmentConfig = {
  network?: 'online' | 'offline' | 'airplane';
  lowPower?: 'off';
  screen?: 'awake';
  doNotDisturb?: boolean;
  otherApps?: 'closed';
  /** Default 'clear-data'. */
  install?: 'keep' | 'clear-data' | 'fresh';
  /** APK for `install: 'fresh'`. */
  apk?: string;
  /** Built `.app` for iOS `install` (default: the newest Release-iphoneos build whose bundle id is the app under test). */
  app?: string;
  /** Default 'auto': 'fail' when the CI env var is set, else 'warn'. */
  enforce?: Enforce;
};

const ALLOWED: Record<string, readonly unknown[] | 'boolean' | 'string'> = {
  network: ['online', 'offline', 'airplane'],
  lowPower: ['off'],
  screen: ['awake'],
  doNotDisturb: 'boolean',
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
    const ok = rule === 'boolean' ? typeof v === 'boolean' : rule === 'string' ? typeof v === 'string' && v !== '' : rule.includes(v);
    if (!ok) throw new Error(`${fn}: ${k} must be ${typeof rule === 'string' ? `a ${rule}` : rule.map((x) => `'${x}'`).join(' | ')}, got ${JSON.stringify(v)}`);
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

/** Hand-confirmed steps for options perfkit-cli cannot set on iOS. otherApps and install are applied by env-ios-run.ts, so they are not listed. */
export function iosChecklist(cfg: EnvironmentConfig): string[] {
  const out: string[] = [];
  if (cfg.network === 'online') out.push('Connect to Wi-Fi (or cellular) and turn Airplane Mode off.');
  if (cfg.network === 'offline') out.push('Turn Wi-Fi and cellular data off (Settings > Wi-Fi, Settings > Cellular).');
  if (cfg.network === 'airplane') out.push('Turn Airplane Mode on (Control Center or Settings).');
  if (cfg.lowPower === 'off') out.push('Turn Low Power Mode off (Settings > Battery).');
  if (cfg.screen === 'awake') out.push('Set Auto-Lock to Never (Settings > Display & Brightness > Auto-Lock) and keep the screen unlocked.');
  if (cfg.doNotDisturb === true) out.push('Enable Do Not Disturb (Control Center > Focus).');
  if (cfg.doNotDisturb === false) out.push('Turn Do Not Disturb off (Control Center > Focus).');
  return out;
}

export type Assessment = { problems: string[]; applied: string[] };

/** env-run results -> problems (failed, or skipped because it could not be applied) and a one-line-each summary of what held. */
export function assess(results: EnvResult[]): Assessment {
  const problems: string[] = [];
  const applied: string[] = [];
  for (const r of results) {
    if (r.status === 'failed') problems.push(`${r.option}: did not take: ${r.error ?? 'unknown error'}`);
    else if (r.status === 'skipped') problems.push(`${r.option}: could not be applied: ${r.error ?? 'unknown reason'}`);
    else applied.push(`${r.option}: ${r.status === 'already-set' ? 'already set' : 'applied'} (${r.after ?? r.before})`);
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
