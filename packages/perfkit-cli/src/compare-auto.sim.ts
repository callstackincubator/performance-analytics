/**
 * Fake samples and a replay of the auto loop, for the tests and for the null simulation (not a test file itself).
 */
import { compareSides, summarize, type MeasureVerdict, type SideSamples } from './compare.ts';
import { autoStep, newAutoState, type AutoConfig, type AutoStep } from './compare-auto.ts';
import { mulberry32 } from './stats.ts';
import type { MetricKey } from './metrics.ts';

/** How one metric of a fake side is spread: launch-to-launch offset and iteration noise, both normal, in the metric's unit. */
export type Spec = { center: number; launchSd: number; iterSd: number };
export type Specs = Partial<Record<MetricKey, Spec>>;

/** A side of `pairs` launches of 10 iterations per metric, drawn from `specs`. */
export function sideOf(seed: number, pairs: number, specs: Specs): SideSamples {
  const r = mulberry32(seed);
  const normal = () => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
  const metrics: SideSamples[number]['metrics'] = {};
  for (const [k, s] of Object.entries(specs) as [MetricKey, Spec][]) {
    metrics[k] = Array.from({ length: pairs }, () => {
      const off = normal() * s.launchSd;
      return Array.from({ length: 10 }, () => Math.max(0, s.center + off + normal() * s.iterSd));
    });
  }
  return [{ title: 'posts', measure: 'open', metrics }];
}

/** The first `n` launches of every metric: what the samples were after `n` pairs. */
export const take = (side: SideSamples, n: number): SideSamples => side.map((e) => ({ ...e, metrics: Object.fromEntries(Object.entries(e.metrics).map(([k, c]) => [k, c.slice(0, n)])) }));

/** Runs the auto loop over pre-drawn samples: pair by pair from `min`, until it stops. */
export function runAuto(base: SideSamples, head: SideSamples, cfg: AutoConfig): { step: AutoStep; pairs: number; history: AutoStep[] } {
  const state = newAutoState();
  const history: AutoStep[] = [];
  for (let pairs = cfg.min; ; pairs++) {
    const step = autoStep(take(base, pairs), take(head, pairs), pairs, cfg, state);
    history.push(step);
    if (step.stop) return { step, pairs, history };
  }
}


/** Per-metric verdict tallies over every seed and judged metric. */
export type Mix = Record<'regression' | 'improvement' | 'same' | 'inconclusive', number>;
export type NullRates = { seeds: number; auto: number; autoMeanPairs: number; fixed: Record<number, number>; mix: { auto: Mix; fixed: Record<number, Mix> } };

/** Both sides drawn from the same distributions, so every regression is a false alarm. Counts the seeds on which any metric was flagged. */
export function nullSimulation(seeds: number, first: number, specs: Specs, fixedPairs: number[], cfg: AutoConfig): NullRates {
  const zero = (): Mix => ({ regression: 0, improvement: 0, same: 0, inconclusive: 0 });
  const out: NullRates = { seeds, auto: 0, autoMeanPairs: 0, fixed: Object.fromEntries(fixedPairs.map((n) => [n, 0])), mix: { auto: zero(), fixed: Object.fromEntries(fixedPairs.map((n) => [n, zero()])) } };
  const tally = (mix: Mix, m: MeasureVerdict[]) => {
    for (const x of m.flatMap((y) => y.metrics)) if (x.verdict in mix) mix[x.verdict as keyof Mix]++;
  };
  const flagged = (m: MeasureVerdict[]) => (summarize(m).verdict === 'regression' ? 1 : 0);
  for (let s = first; s < first + seeds; s++) {
    const base = sideOf(s * 2, cfg.max, specs);
    const head = sideOf(s * 2 + 1, cfg.max, specs);
    const auto = runAuto(base, head, cfg);
    out.auto += flagged(auto.step.measures!);
    tally(out.mix.auto, auto.step.measures!);
    out.autoMeanPairs += auto.pairs / seeds;
    for (const n of fixedPairs) {
      const m = compareSides(take(base, n), take(head, n)).measures;
      out.fixed[n] += flagged(m);
      tally(out.mix.fixed[n], m);
    }
  }
  return out;
}

/** A noisy fullDisplay, a quieter cpu, a very noisy jank, and a hitch (informational: never judged). */
export const NULL_SPECS: Specs = {
  fullDisplay: { center: 600, launchSd: 18, iterSd: 36 },
  cpu: { center: 20, launchSd: 0.6, iterSd: 1.2 },
  jank: { center: 5, launchSd: 1.5, iterSd: 3 },
  hitch: { center: 50, launchSd: 10, iterSd: 20 },
};
