import type { CpuSample, FpsSample, Reduced } from './types.ts';

const MB = 1024 * 1024;

/**
 * Turns the samples around one `run` window [t0, t1] (host ms) into one value per metric. Pure, no outlier handling:
 *  - cpu: cumulative CPU-time counter delta / device wall time, over the two samples that bracket the window (the last
 *    sample at or before t0 and the first at or after t1), so the window snaps out to sample edges. 100 = one core.
 *    null without both brackets, across a collector restart (epoch change), or on a counter/clock regression.
 *  - memory: peak MB of the samples inside the window; when none falls inside (a run shorter than the sampling
 *    interval), the peak of the two bracketing samples; null when neither exists.
 *  - fps: mean of the non-null buckets overlapping the window; null when none.
 */
export function reduce(cpu: CpuSample[], fps: FpsSample[], t0: number, t1: number): Reduced {
  const sorted = [...cpu].sort((a, b) => a.at - b.at);
  let lo = -1;
  let hi = -1;
  sorted.forEach((s, i) => { if (s.at <= t0) lo = i; });
  for (let i = lo + 1; i < sorted.length; i++) if (sorted[i].at >= t1) { hi = i; break; }

  let cpuPercent: number | null = null;
  let windowMs = t1 - t0;
  let sampleCount = sorted.filter((s) => s.at >= t0 && s.at <= t1).length;
  if (lo >= 0 && hi > lo && sorted[lo].epoch === sorted[hi].epoch) {
    const wallUs = sorted[hi].deviceUs - sorted[lo].deviceUs;
    const cpuUs = sorted[hi].cpuTimeUs - sorted[lo].cpuTimeUs;
    windowMs = wallUs / 1000;
    sampleCount = hi - lo + 1;
    if (wallUs > 0 && cpuUs >= 0) cpuPercent = (cpuUs / wallUs) * 100;
  }

  const within = sorted.filter((s) => s.at >= t0 && s.at <= t1);
  const inside = within.length ? within : lo >= 0 && hi > lo ? [sorted[lo], sorted[hi]] : [];
  const memory = inside.length ? Math.max(...inside.map((s) => s.memoryBytes)) / MB : null;

  const overlapping = fps.filter((b) => b.fps !== null && b.at > t0 && b.at - b.intervalMs < t1);
  const fpsMean = overlapping.length ? overlapping.reduce((sum, b) => sum + (b.fps as number), 0) / overlapping.length : null;

  return { cpu: cpuPercent, memory, fps: fpsMean, windowMs, sampleCount };
}
