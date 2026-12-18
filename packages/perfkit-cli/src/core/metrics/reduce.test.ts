import test from 'node:test';
import assert from 'node:assert/strict';
import { reduce, reduceLaunch } from './reduce.ts';
import type { CpuSample } from './types.ts';

const MB = 1024 * 1024;
// host ms `at`, device µs, cumulative cpu µs, bytes
const c = (at: number, deviceUs: number, cpuTimeUs: number, mb = 100, epoch = 1): CpuSample => ({ at, deviceUs, cpuTimeUs, memoryBytes: mb * MB, epoch });

test('cpu is the counter delta over the bracketing samples, 100 = one core', () => {
  const cpu = [c(1000, 1_000_000, 0), c(2000, 2_000_000, 500_000), c(3000, 3_000_000, 2_000_000)];
  const r = reduce(cpu, 1500, 2500); // brackets: 1000 (<= t0) and 3000 (>= t1)
  assert.equal(r.cpu, 100); // 2_000_000 µs cpu over 2_000_000 µs wall
  assert.equal(r.windowMs, 2000);
  assert.equal(r.sampleCount, 3);
});

test('cpu above 100 means more than one core', () => {
  const r = reduce([c(0, 0, 0), c(1000, 1_000_000, 1_500_000)], 0, 1000);
  assert.equal(r.cpu, 150);
});

test('cpu is null without both brackets, across a restart, and on counter regression', () => {
  assert.equal(reduce([c(2000, 2e6, 0)], 1000, 1500).cpu, null, 'no sample at or before t0');
  assert.equal(reduce([c(1000, 1e6, 0)], 1500, 2000).cpu, null, 'no sample at or after t1');
  assert.equal(reduce([c(1000, 1e6, 900), c(2000, 2e6, 10, 100, 2)], 1500, 1800).cpu, null, 'epoch changed');
  assert.equal(reduce([c(1000, 1e6, 900), c(2000, 2e6, 10)], 1500, 1800).cpu, null, 'counter went backwards');
  assert.equal(reduce([], 0, 10).cpu, null);
});

test('memory is the peak in MB of the samples inside the window', () => {
  const cpu = [c(100, 1, 0, 50), c(1200, 2, 0, 80), c(1700, 3, 0, 120), c(2500, 4, 0, 400)];
  assert.equal(reduce(cpu, 1000, 2000).memory, 120);
});

test('a window shorter than the sampling interval takes the peak of its two bracketing samples', () => {
  const cpu = [c(1000, 1, 0, 80), c(2000, 2, 0, 120), c(3000, 3, 0, 400)];
  assert.equal(reduce(cpu, 1300, 1600).memory, 120);
});

test('memory is null without samples inside or around the window', () => {
  assert.equal(reduce([c(1000, 1, 0, 80)], 1300, 1600).memory, null);
  assert.equal(reduce([], 1300, 1600).memory, null);
});



// the old process (epoch 1) is stopped at 1000 ms; the new one starts at 1100 and is first sampled at 1300
const restarted = [c(900, 900_000, 5_000_000, 300), c(1000, 1_000_000, 5_100_000, 310), c(1300, 1_300_000, 150_000, 60, 2), c(1500, 1_500_000, 300_000, 90, 2), c(1700, 1_700_000, 320_000, 70, 2)];
const start = { at: 1100, deviceMs: 1100, cold: true };

test('a launch counts the new process only, from its start: cpu needs no sample before it, memory ignores the replaced process', () => {
  const r = reduceLaunch(restarted, start, 1450);
  assert.equal(r.cpu, 75); // 300 ms of CPU by the sample at 1500, 400 ms after the start
  assert.equal(r.cpuTime, 300);
  assert.equal(r.memory, 90);
  assert.equal(r.windowMs, 400);
  assert.equal(r.sampleCount, 2);
  assert.equal(reduce(restarted, 950, 1450).cpu, null, 'the plain reduction cannot span two processes');
});

test('a launch without an honest cpu value: no sample after the window, not a cold start, or a process replaced inside it', () => {
  assert.deepEqual(reduceLaunch(restarted, start, 1800), { cpu: null, cpuTime: null, memory: 90, windowMs: 700, sampleCount: 3 });
  assert.equal(reduceLaunch(restarted, { ...start, cold: false }, 1450).cpu, null);
  assert.equal(reduceLaunch(restarted, { ...start, cold: false }, 1450).cpuTime, null);
  assert.equal(reduceLaunch([...restarted.slice(0, 3), c(1500, 1_500_000, 10_000, 20, 3)], start, 1450).cpu, null);
  assert.deepEqual(reduceLaunch([], start, 1450), { cpu: null, cpuTime: null, memory: null, windowMs: 350, sampleCount: 0 });
});

test('a launch: cpuTime is the work, cpu its rate; a shorter start with the same work keeps cpuTime and raises cpu', () => {
  // 300 ms of CPU, first sampled when the start ends, 500 ms or 200 ms after it began
  const startOf = (wallMs: number) => reduceLaunch([c(1100 + wallMs, (1100 + wallMs) * 1000, 300_000, 80, 2)], start, 1100 + wallMs);
  const slow = startOf(500);
  const fast = startOf(200);
  assert.deepEqual([slow.cpuTime, fast.cpuTime], [300, 300]);
  assert.deepEqual([slow.cpu, fast.cpu], [60, 150]);
});

test('cpuTime is for launches only: a plain window has none', () => {
  assert.equal(reduce([c(1000, 1_000_000, 0), c(2000, 2_000_000, 500_000)], 1000, 2000).cpuTime, null);
});
