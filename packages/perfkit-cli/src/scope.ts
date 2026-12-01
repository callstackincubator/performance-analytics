import { fileURLToPath } from 'node:url';
import { METRIC_KEYS, type Budgets, type MetricKey } from './metrics.ts';
import type { MockSpec } from './mock.ts';
import { parseRoute } from './native/route.ts';
import { mergeEnvironment, splitEnvironment, type EnvironmentConfig, type EnvironmentInput, type EnvPlatform } from './environment.ts';
import type { UnmockedPolicy } from './native/contract.ts';
import type { DisplaySpec } from './core/metrics/lab/display.ts';

/**
 * Scoped config for contracts: `perf.mock / iterations / budget / timeout` called at file level (the file's root scope)
 * or inside `perf.describe(title, body)`. Everything is synchronous at module evaluation, like e2e's `describe`.
 * A test snapshots the chain root → describe → … at the moment `perf(title, body)` registers it, so config
 * calls apply to the tests that come after them; inner scopes override outer ones.
 */

export type Iterations = { warmup: number; measured: number };
export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS';
/** `GET /posts` (default origin), `GET api:/posts` (alias from the app's `origins`), `GET https://cdn.example.com/feed` (literal origin); `:id` segments match any value. */
export type Route = `${HttpMethod} ${string}`;
export type BudgetLimits = { p50?: number; p95?: number };
/** `perf.budget(metric, …)` takes one set of limits or one per platform (either key optional). */
export type BudgetInput = BudgetLimits | { ios?: BudgetLimits; android?: BudgetLimits };
/** `perf.device(…)` takes one name or one per platform (either key optional). */
export type DeviceInput = string | { ios?: string; android?: string };

/** What one scope (or the merge of a chain of them) declares. */
export type ScopeConfig = {
  mocks: Record<string, MockSpec>;
  iterations?: Iterations;
  /** How many times the whole test (app launch, warmup + measured iterations) repeats; default 1. */
  runs?: number;
  budgets: Budgets;
  /** `perf.display()`: which app measures end the initial / full display. */
  display?: DisplaySpec;
  /** `perf.network()`: what happens to a request no mock serves. */
  unmocked?: UnmockedPolicy;
  timeout?: number;
  /** `perf.device()`: the device these tests must run on, taking precedence over `mobile({ device })` in e2e.config.ts. */
  device?: string;
  /** `perf.environment()`; merged key by key over the reporter's defaults in perf(). */
  environment?: EnvironmentConfig;
  /** `perf.platform(p, …)` and per-platform `perf.environment` values: what only that platform's runs add on top of this scope. */
  platforms?: Partial<Record<EnvPlatform, PlatformConfig>>;
};

/** What can differ per platform: budgets, the environment and the device. */
export type PlatformConfig = { budgets: Budgets; environment?: EnvironmentConfig; /** `perf.device({ ios, android })` of this scope. */ device?: string };

/** A test's resolved config plus its identity. */
export type Resolved = ScopeConfig & {
  /** `describe › describe › test`; what reports, fixtures and `perfkit-cli mocks --grep` use. */
  title: string;
  /** The test's own title (what e2e registers inside its own `describe`). */
  leaf: string;
  /** Effective budgets and environment per platform: the chain's platform-independent values with its `perf.platform` values layered in scope order (inner wins). perf() picks the active target's. */
  byPlatform: Record<EnvPlatform, PlatformConfig>;
};

const emptyScope = (): ScopeConfig => ({ mocks: {}, budgets: {} });
const emptyPlatform = (): PlatformConfig => ({ budgets: {} });

/** Frames inside these files are the framework itself; the first frame outside them is the contract file. */
const OWN = /[\\/](perf|scope)\.(ts|js|mjs)$/;

/** Absolute path of the file that called into perf (the first stack frame that is not this package's perf.ts/scope.ts). */
export function callerFile(stack = new Error().stack ?? ''): string {
  for (const line of stack.split('\n').slice(1)) {
    const m = /\(?((?:file:\/\/)?[\\/][^():]*?):\d+:\d+\)?\s*$/.exec(line);
    if (!m) continue;
    let file = m[1];
    if (file.startsWith('file://')) {
      try {
        file = fileURLToPath(file);
      } catch {
        continue;
      }
    }
    if (OWN.test(file)) continue;
    return file;
  }
  return '<unknown>';
}

export class Scopes {
  private roots = new Map<string, ScopeConfig>();
  private stack: { title: string; config: ScopeConfig; platform?: EnvPlatform }[] = [];
  private running = 0;

  /** Test hook: forget everything. */
  reset(): void {
    this.roots.clear();
    this.stack = [];
    this.running = 0;
  }

  /** Marks a test body as running; config calls made until `end()` throw. */
  begin(): void {
    this.running++;
  }
  end(): void {
    this.running = Math.max(0, this.running - 1);
  }

  private root(file: string): ScopeConfig {
    let r = this.roots.get(file);
    if (!r) this.roots.set(file, (r = emptyScope()));
    return r;
  }

  /** The scope config calls write to: the innermost `describe`, else the calling file's root. */
  private current(file: string): ScopeConfig {
    return this.stack.length ? this.stack[this.stack.length - 1].config : this.root(file);
  }

  private guard(fn: string, perPlatform = false): void {
    const top = this.stack[this.stack.length - 1];
    if (top?.platform && !perPlatform) throw new Error(`${fn}() inside perf.platform('${top.platform}', …): only perf.budget and perf.environment can differ per platform`);
    if (this.running > 0) {
      throw new Error(
        `${fn}() was called while a perf test is running. Config calls (perf.mock, perf.iterations, perf.runs, perf.budget, perf.display, perf.network, perf.timeout, perf.device, perf.environment) are scoped: ` +
          `put them at the top of the file or inside perf.describe(), before the perf() tests they apply to, never inside a test body.`,
      );
    }
  }

  mock(route: string, spec: MockSpec, file: string): void {
    this.guard('perf.mock');
    if (!parseRoute(route)) throw new Error(`perf.mock('${route}'): route must look like 'GET /users', 'GET api:/users' (origin alias) or 'GET https://cdn.example.com/feed' (METHOD [origin]/path, no query string)`);
    if (!spec || (spec.kind !== 'generate' && spec.kind !== 'describe')) throw new Error(`perf.mock('${route}'): second argument must be mock.generate(...) or mock.describe(...)`);
    this.current(file).mocks[route] = spec;
  }

  iterations(it: Iterations, file: string): void {
    this.guard('perf.iterations');
    const ok = (n: unknown, min: number) => typeof n === 'number' && Number.isInteger(n) && n >= min;
    if (!it || !ok(it.warmup, 0) || !ok(it.measured, 1)) throw new Error('perf.iterations({ warmup, measured }): warmup is an integer >= 0 and measured an integer >= 1');
    this.current(file).iterations = { warmup: it.warmup, measured: it.measured };
  }

  runs(n: number, file: string): void {
    this.guard('perf.runs');
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1) throw new Error('perf.runs(n): n is an integer >= 1');
    this.current(file).runs = n;
  }

  budget(metric: MetricKey, limits: BudgetInput, file: string): void {
    this.guard('perf.budget', true);
    if (!(METRIC_KEYS as readonly string[]).includes(metric)) throw new Error(`perf.budget('${metric}'): metric must be one of ${METRIC_KEYS.join(', ')}`);
    const shape = `limits are { p50?: number, p95?: number } with at least one, or per platform { ios?: { p50?, p95? }, android?: { p50?, p95? } }`;
    const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
    if (!isObj(limits)) throw new Error(`perf.budget('${metric}', …): ${shape}`);
    const keys = Object.keys(limits);
    const checkLimits = (l: unknown, where: string): BudgetLimits => {
      const k = isObj(l) ? Object.keys(l) : [];
      if (!k.length || k.some((x) => (x !== 'p50' && x !== 'p95') || typeof (l as Record<string, unknown>)[x] !== 'number')) throw new Error(`perf.budget('${metric}', …): ${where} limits are { p50?: number, p95?: number } with at least one`);
      return { ...(l as BudgetLimits) };
    };
    const platformKeys = keys.filter((k) => k === 'ios' || k === 'android');
    if (!platformKeys.length) {
      if (keys.some((k) => k === 'p50' || k === 'p95') || !keys.length) {
        this.current(file).budgets[metric] = checkLimits(limits, 'plain');
        return;
      }
      throw new Error(`perf.budget('${metric}', …): unknown key '${keys[0]}'; ${shape}`);
    }
    const bad = keys.find((k) => k !== 'ios' && k !== 'android');
    if (bad) throw new Error(`perf.budget('${metric}', …): ${bad === 'p50' || bad === 'p95' ? `'${bad}' can't be mixed with platform keys` : `unknown platform '${bad}' (use 'ios' or 'android')`}; ${shape}`);
    const inside = this.stack[this.stack.length - 1]?.platform;
    const c = this.current(file);
    for (const pl of platformKeys as EnvPlatform[]) {
      const l = checkLimits((limits as Record<string, unknown>)[pl], `'${pl}'`);
      if (inside) {
        if (inside !== pl) throw new Error(`perf.budget('${metric}', …): a '${pl}' value inside perf.platform('${inside}', …)`);
        c.budgets[metric] = l;
      } else {
        const cur = (c.platforms ??= {});
        (cur[pl] ??= emptyPlatform()).budgets[metric] = l;
      }
    }
  }

  display(spec: DisplaySpec, file: string): void {
    this.guard('perf.display');
    const name = (v: unknown) => typeof v === 'string' && v.trim().length > 0;
    const keys = Object.keys(spec ?? {});
    if (!keys.length || keys.some((k) => (k !== 'initial' && k !== 'full') || !name((spec as Record<string, unknown>)[k]))) {
      throw new Error("perf.display({ initial?, full? }): each is the name of an app performance.measure/mark whose end is that display, e.g. perf.display({ full: 'posts.lcp' }); at least one");
    }
    const c = this.current(file);
    c.display = { ...c.display, ...(spec.initial ? { initial: spec.initial.trim() } : {}), ...(spec.full ? { full: spec.full.trim() } : {}) };
  }

  network(options: { unmocked?: UnmockedPolicy }, file: string): void {
    this.guard('perf.network');
    const keys = Object.keys(options ?? {});
    const u = (options as { unmocked?: unknown } | undefined)?.unmocked;
    if (!keys.length || keys.some((k) => k !== 'unmocked') || (u !== 'block' && u !== 'passthrough')) {
      throw new Error("perf.network({ unmocked }): unmocked is 'block' (answer 503, the default) or 'passthrough' (send the request to the real network)");
    }
    this.current(file).unmocked = u;
  }

  timeout(ms: number, file: string): void {
    this.guard('perf.timeout');
    if (typeof ms !== 'number' || !(ms > 0)) throw new Error('perf.timeout(ms): ms must be a positive number');
    this.current(file).timeout = ms;
  }

  device(device: DeviceInput, file: string): void {
    this.guard('perf.device');
    const name = (v: unknown) => typeof v === 'string' && v.trim().length > 0;
    const c = this.current(file);
    if (device && typeof device === 'object' && !Array.isArray(device)) {
      const keys = Object.keys(device);
      const bad = keys.find((k) => k !== 'ios' && k !== 'android');
      if (bad) throw new Error(`perf.device({ ios?, android? }): unknown platform '${bad}' (use 'ios' or 'android')`);
      if (!keys.length || keys.some((k) => !name((device as Record<string, unknown>)[k]))) throw new Error("perf.device({ ios?, android? }): each is a non-empty device name or id, e.g. { ios: 'iPhone 16', android: 'Pixel 8' }; at least one");
      const cur = (c.platforms ??= {});
      for (const pl of keys as EnvPlatform[]) cur[pl] = { ...emptyPlatform(), ...cur[pl], device: (device as Record<string, string>)[pl].trim() };
      return;
    }
    if (!name(device)) throw new Error("perf.device(name): name is a non-empty string, a simulator/emulator/phone name or id like 'iPhone 17' (exact match, as in mobile({ device })), or { ios?, android? } with one per platform");
    c.device = (device as string).trim();
    // a plain name in this scope replaces this scope's earlier per-platform ones
    if (c.platforms) for (const pl of Object.values(c.platforms)) delete pl.device;
  }

  environment(cfg: EnvironmentInput, file: string): void {
    this.guard('perf.environment', true);
    const { base, platforms } = splitEnvironment(cfg);
    const c = this.current(file);
    c.environment = mergeEnvironment(c.environment, base);
    const inside = this.stack[this.stack.length - 1]?.platform;
    for (const [pl, env] of Object.entries(platforms) as [EnvPlatform, EnvironmentConfig][]) {
      if (inside && inside !== pl) throw new Error(`perf.environment: a '${pl}' value inside perf.platform('${inside}', …)`);
      const cur = (c.platforms ??= {});
      cur[pl] = { ...emptyPlatform(), ...cur[pl], environment: mergeEnvironment(cur[pl]?.environment, env) };
    }
  }

  /**
   * Runs `body` for one platform only: `perf.budget` and `perf.environment` calls inside apply to that platform's runs
   * and win over the platform-independent ones of the same scope. The body must be synchronous.
   */
  platform(platform: EnvPlatform, body: () => void, file: string): void {
    if (this.stack.some((s) => s.platform)) throw new Error('perf.platform cannot be nested');
    this.guard('perf.platform');
    if (platform !== 'ios' && platform !== 'android') throw new Error(`perf.platform(platform, body): platform is 'ios' or 'android', got ${JSON.stringify(platform)}`);
    const parent = this.current(file);
    this.stack.push({ title: '', config: emptyScope(), platform });
    let inner: ScopeConfig;
    try {
      const r = body() as unknown;
      if (r && typeof (r as Promise<unknown>).then === 'function') throw new Error(`perf.platform('${platform}'): the body must be synchronous (registration happens while the file loads); don't make it async`);
    } finally {
      inner = this.stack.pop()!.config;
    }
    const cur = (parent.platforms ??= {});
    const into = (cur[platform] ??= emptyPlatform());
    Object.assign(into.budgets, inner.budgets);
    into.environment = mergeEnvironment(into.environment, inner.environment, inner.platforms?.[platform]?.environment);
  }

  /** Runs `body` inside a new scope. The body must be synchronous (like e2e's `describe`). */
  describe(title: string, body: () => void, file: string): void {
    this.guard('perf.describe');
    this.stack.push({ title, config: emptyScope() });
    try {
      const r = body() as unknown;
      if (r && typeof (r as Promise<unknown>).then === 'function') {
        throw new Error(`perf.describe('${title}'): the body must be synchronous (registration happens while the file loads); don't make it async`);
      }
    } finally {
      this.stack.pop();
    }
  }

  /** Titles of the enclosing describes, outermost first. */
  path(): string[] {
    return this.stack.filter((s) => !s.platform).map((s) => s.title);
  }

  /** Merges root → describes: mocks per route, budgets per metric, iterations/timeout replaced; inner wins. */
  resolve(file: string, title: string): Resolved {
    const out: Resolved = { ...emptyScope(), title: [...this.path(), title].join(' › '), leaf: title, byPlatform: { ios: emptyPlatform(), android: emptyPlatform() } };
    for (const s of [this.root(file), ...this.stack.map((x) => x.config)]) {
      Object.assign(out.mocks, s.mocks);
      Object.assign(out.budgets, s.budgets);
      if (s.display) out.display = { ...out.display, ...s.display };
      if (s.iterations) out.iterations = s.iterations;
      if (s.runs !== undefined) out.runs = s.runs;
      if (s.unmocked !== undefined) out.unmocked = s.unmocked;
      if (s.timeout !== undefined) out.timeout = s.timeout;
      if (s.device !== undefined) out.device = s.device;
      if (s.environment) out.environment = mergeEnvironment(out.environment, s.environment);
      // each scope's platform-independent values reach both platforms, then its platform's own on top (inner scopes still win)
      for (const pl of ['ios', 'android'] as const) {
        const eff = out.byPlatform[pl];
        Object.assign(eff.budgets, s.budgets, s.platforms?.[pl]?.budgets);
        eff.environment = mergeEnvironment(eff.environment, s.environment, s.platforms?.[pl]?.environment);
        // a scope's plain perf.device reaches both platforms; its per-platform one wins for that platform (inner scopes still win)
        if (s.device !== undefined) eff.device = s.device;
        const d = s.platforms?.[pl]?.device;
        if (d !== undefined) eff.device = d;
      }
    }
    return out;
  }
}

/** The one registry perf() uses. */
export const scopes = new Scopes();
