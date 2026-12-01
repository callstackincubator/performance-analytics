/**
 * Statistics behind `perfkit-cli compare`: a hierarchical bootstrap confidence interval for the relative change of a percentile.
 *
 * Samples come in clusters: one cluster = the measured iterations of one app launch (one alternation of the ABAB schedule).
 * Iterations of a launch share its warm state, so treating all of them as independent (a plain Mann-Whitney over every iteration)
 * overstates the evidence and flags noise. The bootstrap therefore resamples at both levels, launches first and iterations inside
 * each drawn launch, so launch-to-launch variance is part of the interval.
 */
import { percentile } from './metrics.ts';

/** Deterministic PRNG (mulberry32): the same samples always give the same interval, so a verdict is reproducible. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Samples grouped by launch: `clusters[i]` is the measured values of launch i. */
export type Clusters = number[][];

export const flatten = (c: Clusters): number[] => c.flat();

/** One bootstrap replicate: draw launches with replacement, then iterations with replacement inside each drawn launch. */
function resample(c: Clusters, rand: () => number): number[] {
  const out: number[] = [];
  for (let i = 0; i < c.length; i++) {
    const cluster = c[Math.floor(rand() * c.length)];
    for (let j = 0; j < cluster.length; j++) out.push(cluster[Math.floor(rand() * cluster.length)]);
  }
  return out;
}

export type Interval = { lo: number; hi: number };

/**
 * Two-sided (1 - alpha) percentile-bootstrap interval of `stat(head) - stat(base)`, as a percent of |stat(base)| when `relative`,
 * else absolute. `stat` is a percentile of the pooled samples. Returns null when a side has no samples or base is 0 (relative).
 */
export function bootstrapDelta(base: Clusters, head: Clusters, p: number, opts: { relative?: boolean; resamples?: number; alpha?: number; seed?: number } = {}): Interval | null {
  const { relative = true, resamples = 2000, alpha = 0.05, seed = 1 } = opts;
  if (!flatten(base).length || !flatten(head).length) return null;
  const rand = mulberry32(seed);
  const deltas: number[] = [];
  for (let r = 0; r < resamples; r++) {
    const b = percentile(resample(base, rand), p);
    const h = percentile(resample(head, rand), p);
    if (relative) {
      if (b === 0) continue;
      deltas.push(((h - b) / Math.abs(b)) * 100);
    } else deltas.push(h - b);
  }
  if (deltas.length < resamples / 2) return null;
  deltas.sort((x, y) => x - y);
  const at = (q: number) => deltas[Math.min(deltas.length - 1, Math.max(0, Math.floor(q * deltas.length)))];
  return { lo: at(alpha / 2), hi: at(1 - alpha / 2) };
}
