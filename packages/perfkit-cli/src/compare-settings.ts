/**
 * How many launches `perfkit-cli compare` runs: a fixed number of ABAB pairs, or `auto` (an adaptive count between `min` and `max`).
 * Light module (no imports beyond metrics.ts): the argument parser and the perf.config.ts validator both use it.
 */
import { METRIC_KEYS, type MetricKey } from './metrics.ts';

/** Default when neither `--alternations` nor `compare.alternations` is set: adaptive, 3 to 10 pairs (a count gives fixed mode). */
export const DEFAULT_ALTERNATIONS: AlternationsInput = 'auto';
/**
 * Fewest launches per side. With 2 launches the bootstrap can only draw 3 distinct combinations per side, so its interval says nothing;
 * this holds for fixed mode too.
 */
export const MIN_ALTERNATIONS = 3;
export const DEFAULT_AUTO_MIN = MIN_ALTERNATIONS;
export const DEFAULT_AUTO_MAX = 10;

/** What `--alternations` / `compare.alternations` accept: a count, `'auto'`, or `{ min, max }` (each defaulting to 3 / 10). */
export type AlternationsInput = number | 'auto' | { min?: number; max?: number };
export type Alternations = { mode: 'fixed'; n: number } | { mode: 'auto'; min: number; max: number };

const isCount = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= MIN_ALTERNATIONS;

/** An error message when `v` is not a valid `compare.alternations`, else undefined. */
export function alternationsError(v: unknown): string | undefined {
  if (v === 'auto' || isCount(v)) return undefined;
  if (typeof v === 'object' && v !== null && !Array.isArray(v)) {
    const o = v as Record<string, unknown>;
    for (const k of Object.keys(o)) if (k !== 'min' && k !== 'max') return `unknown key "compare.alternations.${k}" (known: min, max)`;
    if (o.min !== undefined && !isCount(o.min)) return `compare.alternations.min must be an integer >= ${MIN_ALTERNATIONS}`;
    if (o.max !== undefined && !isCount(o.max)) return `compare.alternations.max must be an integer >= ${MIN_ALTERNATIONS}`;
    if ((o.max ?? DEFAULT_AUTO_MAX) < (o.min ?? DEFAULT_AUTO_MIN)) return 'compare.alternations.max must be >= min';
    return undefined;
  }
  return `compare.alternations must be an integer >= ${MIN_ALTERNATIONS}, "auto", or { min, max }`;
}

/** An error message when `v` is not a valid `compare.waitFor` (a list of metric keys), else undefined. */
export function waitForError(v: unknown): string | undefined {
  const judged = METRIC_KEYS.filter((k) => !isInformational(k));
  if (!Array.isArray(v) || !v.length || !v.every((k) => (METRIC_KEYS as readonly unknown[]).includes(k))) return `compare.waitFor must be a non-empty list of metric keys (${judged.join(', ')})`;
  const info = v.filter((k) => isInformational(k));
  if (info.length) return `compare.waitFor cannot list ${info.join(', ')}: ${info.length === 1 ? 'it is' : 'they are'} informational (unstable) and never part of the stop check`;
  return undefined;
}

/** The flag wins over the config. `auto` on the command line uses the config's `{ min, max }` when it has them. */
export function resolveAlternations(flag: number | 'auto' | undefined, config: AlternationsInput | undefined): Alternations {
  const pick: AlternationsInput = flag ?? config ?? DEFAULT_ALTERNATIONS;
  if (typeof pick === 'number') return { mode: 'fixed', n: pick };
  const o = flag === 'auto' ? (typeof config === 'object' ? config : {}) : typeof pick === 'object' ? pick : {};
  return { mode: 'auto', min: o.min ?? DEFAULT_AUTO_MIN, max: o.max ?? DEFAULT_AUTO_MAX };
}

/** Most launches per side. */
export const maxLaunches = (a: Alternations): number => (a.mode === 'fixed' ? a.n : a.max);

/**
 * Metrics that are measured, shown and saved but never judged: too unstable on a device to gate on. Their verdict is `informational`; they
 * never count as a regression, never take part in the auto-mode stop check, and `compare.waitFor` may not list them.
 */
export const INFORMATIONAL_METRICS: readonly MetricKey[] = ['hitch'];
export const isInformational = (k: MetricKey): boolean => INFORMATIONAL_METRICS.includes(k);

/**
 * Metrics that another one replaces where both were measured: there the first is shown but not judged. An app start's `cpu` is its CPU
 * time over a window as long as the start, so single-threaded work that makes the start slower makes `cpu` lower; `cpuTime`, the work
 * itself, is judged instead. Elsewhere (no `cpuTime`) `cpu` is judged as before.
 */
export const REPLACED_BY: Partial<Record<MetricKey, MetricKey>> = { cpu: 'cpuTime' };

/** `isInformational` in one measure: also a metric replaced by one that the measure has (`has`). */
export function isInformationalIn(k: MetricKey, has: (metric: MetricKey) => boolean): boolean {
  const by = REPLACED_BY[k];
  return isInformational(k) || (by !== undefined && has(by));
}

export type WaitFor = readonly MetricKey[] | undefined;
