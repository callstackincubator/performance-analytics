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

/** Percent a metric's whole interval must stay inside to be proven `same`, per metric. */
export type SameMargins = Record<MetricKey, number>;

/**
 * Default `same` margins wider than the regression threshold, for metrics whose app launches vary more than it on a device: with the same
 * app on both sides, 10 pairs on an Android emulator gave intervals of about ±8% for jank and ±11% for cpu, so ±5% could never be proven.
 * Other metrics use the threshold. A margin only decides `same`; a regression is still anything past the threshold.
 */
export const DEFAULT_SAME_MARGIN_PCT: Partial<Record<MetricKey, number>> = { cpu: 12.5, jank: 10 };

/** Each metric's `same` margin: `compare.sameMargin` when set, else the default, never tighter than the regression threshold. */
export function resolveSameMargins(threshold: number, config?: Partial<Record<MetricKey, number>>): SameMargins {
  return Object.fromEntries(METRIC_KEYS.map((k) => [k, config?.[k] ?? Math.max(threshold, DEFAULT_SAME_MARGIN_PCT[k] ?? threshold)])) as SameMargins;
}

/** An error message when `v` is not a valid `compare.sameMargin` (judged metric keys to positive percents), else undefined. */
export function sameMarginError(v: unknown): string | undefined {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return 'compare.sameMargin must be an object of metric keys to percents, e.g. { cpu: 12.5 }';
  for (const [k, pct] of Object.entries(v)) {
    if (!(METRIC_KEYS as readonly string[]).includes(k)) return `unknown key "compare.sameMargin.${k}" (known: ${METRIC_KEYS.filter((m) => !isInformational(m)).join(', ')})`;
    if (isInformational(k as MetricKey)) return `compare.sameMargin cannot set ${k}: it is informational (unstable) and never judged`;
    if (!(typeof pct === 'number' && Number.isFinite(pct) && pct > 0)) return `compare.sameMargin.${k} must be a positive number (percent)`;
  }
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

export type WaitFor = readonly MetricKey[] | undefined;
