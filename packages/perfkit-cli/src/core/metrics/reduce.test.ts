import test from 'node:test';
import assert from 'node:assert/strict';
import { reduce } from './reduce.ts';
import type { CpuSample, FpsSample } from './types.ts';

const MB = 1024 * 1024;
// host ms `at`, device µs, cumulative cpu µs, bytes
const c = (at: number, deviceUs: number, cpuTimeUs: number, mb = 100, epoch = 1): CpuSample => ({ at, deviceUs, cpuTimeUs, memoryBytes: mb * MB, epoch });
const f = (at: number, fps: number | null, intervalMs = 1000, key = String(at)): FpsSample => ({ at, intervalMs, fps, key });

test('cpu is the counter delta over the bracketing samples, 100 = one core', () => {
  const cpu = [c(1000, 1_000_000, 0), c(2000, 2_000_000, 500_000), c(3000, 3_000_000, 2_000_000)];
  const r = reduce(cpu, [], 1500, 2500); // brackets: 1000 (<= t0) and 3000 (>= t1)
  assert.equal(r.cpu, 100); // 2_000_000 µs cpu over 2_000_000 µs wall
  assert.equal(r.windowMs, 2000);
  assert.equal(r.sampleCount, 3);
});

test('cpu above 100 means more than one core', () => {
  const r = reduce([c(0, 0, 0), c(1000, 1_000_000, 1_500_000)], [], 0, 1000);
  assert.equal(r.cpu, 150);
});

test('cpu is null without both brackets, across a restart, and on counter regression', () => {
  assert.equal(reduce([c(2000, 2e6, 0)], [], 1000, 1500).cpu, null, 'no sample at or before t0');
  assert.equal(reduce([c(1000, 1e6, 0)], [], 1500, 2000).cpu, null, 'no sample at or after t1');
  assert.equal(reduce([c(1000, 1e6, 900), c(2000, 2e6, 10, 100, 2)], [], 1500, 1800).cpu, null, 'epoch changed');
  assert.equal(reduce([c(1000, 1e6, 900), c(2000, 2e6, 10)], [], 1500, 1800).cpu, null, 'counter went backwards');
  assert.equal(reduce([], [], 0, 10).cpu, null);
});

test('memory is the peak in MB of the samples inside the window', () => {
  const cpu = [c(100, 1, 0, 50), c(1200, 2, 0, 80), c(1700, 3, 0, 120), c(2500, 4, 0, 400)];
  assert.equal(reduce(cpu, [], 1000, 2000).memory, 120);
});

test('a window shorter than the sampling interval takes the peak of its two bracketing samples', () => {
  const cpu = [c(1000, 1, 0, 80), c(2000, 2, 0, 120), c(3000, 3, 0, 400)];
  assert.equal(reduce(cpu, [], 1300, 1600).memory, 120);
});

test('memory is null without samples inside or around the window', () => {
  assert.equal(reduce([c(1000, 1, 0, 80)], [], 1300, 1600).memory, null);
  assert.equal(reduce([], [], 1300, 1600).memory, null);
});

test('fps is the unweighted mean of overlapping non-null buckets; no trimming of outliers', () => {
  const fps = [f(1000, 60), f(2000, 60), f(3000, 2), f(4000, null), f(5000, 60)];
  // buckets (0,1000] (1000,2000] (2000,3000] (3000,4000] (4000,5000]
  assert.equal(reduce([], fps, 1500, 3500).fps, (60 + 2) / 2);
  assert.equal(reduce([], fps, 3100, 3900).fps, null, 'only a null bucket overlaps');
  assert.equal(reduce([], [], 0, 100).fps, null);
});

test('an fps bucket that ends exactly at t0 does not overlap the window', () => {
  assert.equal(reduce([], [f(1000, 30)], 1000, 2000).fps, null);
});
