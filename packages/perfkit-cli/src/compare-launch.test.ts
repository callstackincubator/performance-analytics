import assert from 'node:assert/strict';
import { test } from 'node:test';
import { launchProblems, launchWithRetry, type LaunchResult } from './compare-launch.ts';
import { aggregate, type Metrics } from './metrics.ts';
import type { IterationRecord, PerfReport } from './report.ts';

const iteration = (n: number, metrics: Partial<Metrics> = { cpu: 20 }): IterationRecord => ({
  n, phase: 'measured', run: { pass: true, ms: 1, steps: [] }, reset: { pass: true, ms: 1, steps: [] }, ready: null,
  metrics: { initialDisplay: null, fullDisplay: null, cpu: null, cpuTime: null, memory: null, jank: null, hitch: null, ...metrics },
});
const report = (title: string, over: Partial<PerfReport> = {}, its = [iteration(0), iteration(1)]): PerfReport => ({
  title, startedAt: '2026-01-01T00:00:00.000Z', durationMs: 1, status: 'passed', device: 'sim', build: 'release', metricSources: [], iterations: { warmup: 0, measured: 2 },
  setup: { steps: [] }, mocks: [], measures: [{ name: 'open', planned: { warmup: 0, measured: 2 }, iterations: its, aggregate: aggregate([]), budgets: [] }], ...over,
});
const good: LaunchResult = { status: 0, reports: [report('posts')] };
const crashed: LaunchResult = { status: 1, reports: [report('posts', { status: 'failed', error: 'app crashed' })] };

test('a launch where every test measured everything has no problems', () => {
  assert.deepEqual(launchProblems(good, ['posts']), []);
});

test('breached budgets do not fail a launch, although perfkit-cli run exits 1 for them', () => {
  assert.deepEqual(launchProblems({ status: 1, reports: [report('posts', { status: 'failed', error: 'budgets: open: cpu.p50 80 > 70' })] }, ['posts']), []);
});

test('one failed test fails the launch even when another test measured fine', () => {
  const r: LaunchResult = { status: 1, reports: [report('posts'), report('comments', { status: 'failed', error: "measure('open') iteration 1: run failed: timeout" })] };
  assert.deepEqual(launchProblems(r, ['posts', 'comments']), ["comments: measure('open') iteration 1: run failed: timeout"]);
});

test('a test without a report fails the launch', () => {
  assert.deepEqual(launchProblems({ ...good, status: 1 }, ['posts', 'comments']), ['comments: no report (exit 1)']);
  assert.deepEqual(launchProblems({ status: 2, reports: [] }, ['posts']), ['posts: no report (exit 2)']);
});

test('a measure that was cut short, or has no value at all, fails the launch', () => {
  assert.deepEqual(launchProblems({ status: 0, reports: [report('posts', {}, [iteration(0)])] }, ['posts']), ['posts › open: 1 of 2 iterations ran']);
  assert.deepEqual(launchProblems({ status: 0, reports: [report('posts', {}, [iteration(0, {}), iteration(1, {})])] }, ['posts']), ['posts › open: no metric has a value']);
  assert.deepEqual(launchProblems({ status: 0, reports: [report('posts', { measures: [] })] }, ['posts']), ['posts: nothing was measured']);
});

test('a failing exit status that no report explains fails the launch', () => {
  assert.deepEqual(launchProblems({ ...good, status: 1 }, ['posts']), ['perfkit-cli run exited with 1 but its reports show no failure']);
});

/** Plays `results` one per attempt and records what was run. */
const player = (...results: LaunchResult[]) => {
  const ran: string[] = [];
  return { ran, run: async (name: string) => (ran.push(name), results[ran.length - 1]) };
};

test('a good launch runs once', async () => {
  const p = player(good);
  const r = await launchWithRetry('base-1', ['posts'], p);
  assert.deepEqual(p.ran, ['base-1']);
  assert.deepEqual(r, { name: 'base-1', reports: good.reports, failed: [] });
});

test('a failed launch runs once more under its own name; only the good attempt is used and the failure is kept', async () => {
  const p = player(crashed, good);
  const seen: [string, boolean][] = [];
  const r = await launchWithRetry('head-2', ['posts'], { run: p.run, onFailed: (f, again) => seen.push([f.name, again]) });
  assert.deepEqual(p.ran, ['head-2', 'head-2-retry-1']);
  assert.equal(r.name, 'head-2-retry-1');
  assert.equal(r.reports, good.reports);
  assert.deepEqual(r.failed, [{ name: 'head-2', problems: ['posts: app crashed'] }]);
  assert.deepEqual(seen, [['head-2', true]]);
});

test('a launch that fails twice has no reports to compare', async () => {
  const p = player(crashed, crashed, good);
  const r = await launchWithRetry('head-2', ['posts'], p);
  assert.equal(p.ran.length, 2);
  assert.equal(r.reports, undefined);
  assert.equal(r.failed.length, 2);
});
