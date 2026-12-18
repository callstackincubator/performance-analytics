import type { CpuSample, Reduced } from './types.ts';

const MB = 1024 * 1024;

/**
 * Turns the samples around one `run` window [t0, t1] (host ms) into one value per metric. Pure, no outlier handling:
 *  - cpu: cumulative CPU-time counter delta / device wall time, over the two samples that bracket the window (the last
 *    sample at or before t0 and the first at or after t1), so the window snaps out to sample edges. 100 = one core.
 *    null without both brackets, across a collector restart (epoch change), or on a counter/clock regression.
 *  - memory: peak MB of the samples inside the window; when none falls inside (a run shorter than the sampling
 *    interval), the peak of the two bracketing samples; null when neither exists.
 */
export function reduce(cpu: CpuSample[], t0: number, t1: number): Reduced {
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

  return { cpu: cpuPercent, cpuTime: null, memory, windowMs, sampleCount };
}

/** An app start: host and device time of the process start, and whether the process really began there. */
export type ProcessStart = { at: number; deviceMs: number; cold: boolean };

/**
 * The same two values for a window in which the app was started, over the new process only, from its start to t1 (host ms):
 *  - cpuTime: the new process's whole CPU time (ms) at the first sample at or after t1. A process starts with none, so no sample before
 *    the start is needed. null when the app did not start cold (its process had used CPU before) or the process was replaced in between.
 *  - cpu: that CPU time over the wall time since the start.
 *  - memory: peak MB of the new process's samples up to that one. The process that was replaced never counts.
 */
export function reduceLaunch(cpu: CpuSample[], start: ProcessStart, t1: number): Reduced {
  const samples = cpu.filter((s) => s.deviceUs / 1000 >= start.deviceMs).sort((a, b) => a.deviceUs - b.deviceUs);
  const hi = samples.findIndex((s) => s.at >= t1);
  const used = hi < 0 ? samples : samples.slice(0, hi + 1);
  const memory = used.length ? Math.max(...used.map((s) => s.memoryBytes)) / MB : null;
  const last = hi < 0 ? undefined : samples[hi];
  const wallMs = last ? last.deviceUs / 1000 - start.deviceMs : 0;
  const cpuTime = last && start.cold && wallMs > 0 && last.epoch === samples[0].epoch ? last.cpuTimeUs / 1000 : null;
  const cpuPercent = cpuTime === null ? null : (cpuTime / wallMs) * 100;
  return { cpu: cpuPercent, cpuTime, memory, windowMs: wallMs > 0 ? wallMs : t1 - start.at, sampleCount: used.length };
}
