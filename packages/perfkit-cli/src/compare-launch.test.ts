import assert from 'node:assert/strict';
import { test } from 'node:test';
import { judgeLaunch, launchWithRetry, testTracker, type LaunchResult } from './compare-launch.ts';
import { aggregate, type Metrics } from './metrics.ts';
import type { IterationRecord, PerfReport } from './report.ts';

const iteration = (n: number, metrics: Partial<Metrics> = { cpu: 20 }): IterationRecord => ({
  n, phase: 'measured', run: { pass: true, ms: 1, steps: [] }, reset: { pass: true, ms: 1, steps: [] }, ready: null,
  metrics: { initialDisplay: null, fullDisplay: null, cpu: null, memory: null, jank: null, hitch: null, ...metrics },
});
const report = (title: string, over: Partial<PerfReport> = {}, its = [iteration(0), iteration(1)]): PerfReport => ({
  title, startedAt: '2026-01-01T00:00:00.000Z', durationMs: 1, status: 'passed', device: 'sim', build: 'release', metricSources: [], iterations: { warmup: 0, measured: 2 },
  setup: { steps: [] }, mocks: [], measures: [{ name: 'open', planned: { warmup: 0, measured: 2 }, iterations: its, aggregate: aggregate([]), budgets: [] }], ...over,
});
const good: LaunchResult = { status: 0, reports: [report('posts')] };
const crashed: LaunchResult = { status: 1, reports: [report('posts', { status: 'failed', error: 'app crashed' })] };

const problems = (r: LaunchResult, expected: string[]) => Object.fromEntries(judgeLaunch(r, expected).failed);
const titles = (reports: PerfReport[]) => reports.map((r) => r.title);

test('a launch where every test measured everything has no problems', () => {
  assert.deepEqual(judgeLaunch(good, ['posts']), { passed: good.reports, failed: new Map() });
});

test('breached budgets do not fail a test, although perfkit-cli run exits 1 for them', () => {
  const r: LaunchResult = { status: 1, reports: [report('posts', { status: 'failed', error: 'budgets: open: cpu.p50 80 > 70' })] };
  assert.deepEqual(titles(judgeLaunch(r, ['posts']).passed), ['posts']);
});

test('one failed test fails on its own: the test that measured fine is kept', () => {
  const r: LaunchResult = { status: 1, reports: [report('posts'), report('comments', { status: 'failed', error: "measure('open') iteration 1: run failed: timeout" })] };
  const judged = judgeLaunch(r, ['posts', 'comments']);
  assert.deepEqual(titles(judged.passed), ['posts']);
  assert.deepEqual(Object.fromEntries(judged.failed), { comments: "measure('open') iteration 1: run failed: timeout" });
});

test('a test without a report fails', () => {
  assert.deepEqual(problems({ ...good, status: 1 }, ['posts', 'comments']), { comments: 'no report (exit 1)' });
  assert.deepEqual(problems({ status: 2, reports: [] }, ['posts']), { posts: 'no report (exit 2)' });
});

test('a measure that was cut short, or has no value at all, fails its test', () => {
  assert.deepEqual(problems({ status: 0, reports: [report('posts', {}, [iteration(0)])] }, ['posts']), { posts: 'open: 1 of 2 iterations ran' });
  assert.deepEqual(problems({ status: 0, reports: [report('posts', {}, [iteration(0, {}), iteration(1, {})])] }, ['posts']), { posts: 'open: no metric has a value' });
  assert.deepEqual(problems({ status: 0, reports: [report('posts', { measures: [] })] }, ['posts']), { posts: 'nothing was measured' });
});

test('a failing exit status that no report explains fails every test: none can be trusted', () => {
  const judged = judgeLaunch({ status: 1, reports: [report('posts'), report('comments')] }, ['posts', 'comments']);
  assert.deepEqual(judged.passed, []);
  assert.deepEqual([...judged.failed.values()], ['perfkit-cli run exited with 1 but its reports show no failure', 'perfkit-cli run exited with 1 but its reports show no failure']);
});

test('reports of tests that were not asked for are ignored', () => {
  assert.deepEqual(titles(judgeLaunch({ status: 0, reports: [report('posts'), report('other')] }, ['posts']).passed), ['posts']);
});

/** Plays `results` one per attempt and records what was run, with which tests. */
const player = (...results: LaunchResult[]) => {
  const ran: [string, readonly string[]][] = [];
  return { ran, run: async (name: string, tests: readonly string[]) => (ran.push([name, tests]), results[ran.length - 1]) };
};

test('a good launch runs once', async () => {
  const p = player(good);
  const r = await launchWithRetry('base-1', ['posts'], p);
  assert.deepEqual(p.ran, [['base-1', ['posts']]]);
  assert.deepEqual(r, { reports: good.reports, attempts: ['base-1'], failed: [], failures: [] });
});

test('only the failed tests run again; the tests that passed the first time are kept', async () => {
  const first: LaunchResult = { status: 1, reports: [report('posts'), report('comments', { status: 'failed', error: 'app crashed' })] };
  const p = player(first, { status: 0, reports: [report('comments')] });
  const seen: [string, boolean][] = [];
  const r = await launchWithRetry('head-2', ['posts', 'comments'], { run: p.run, onFailed: (f, again) => seen.push([f.name, again]) });
  assert.deepEqual(p.ran, [['head-2', ['posts', 'comments']], ['head-2-retry-1', ['comments']]]);
  assert.deepEqual(titles(r.reports), ['posts', 'comments']);
  assert.deepEqual(r.attempts, ['head-2', 'head-2-retry-1']);
  assert.deepEqual(r.failed, [{ name: 'head-2', problems: ['comments: app crashed'] }]);
  assert.deepEqual(r.failures, []);
  assert.deepEqual(seen, [['head-2', true]]);
});

test('a test that fails both attempts is a failure of that launch; the others keep their reports', async () => {
  const broken: LaunchResult = { status: 1, reports: [report('posts'), report('list', { status: 'failed', error: 'element not found' })] };
  const p = player(broken, { status: 1, reports: [report('list', { status: 'failed', error: 'element not found again' })] }, good);
  const seen: boolean[] = [];
  const r = await launchWithRetry('base-1', ['posts', 'list'], { run: p.run, onFailed: (_, again) => seen.push(again) });
  assert.equal(p.ran.length, 2);
  assert.deepEqual(titles(r.reports), ['posts']);
  assert.deepEqual(r.failures, [{ title: 'list', problem: 'element not found again', attempt: 'base-1-retry-1' }]);
  assert.equal(r.failed.length, 2);
  assert.deepEqual(seen, [true, false]);
});

test('a launch where every test fails twice has no reports', async () => {
  const p = player(crashed, crashed);
  const r = await launchWithRetry('head-2', ['posts'], p);
  assert.deepEqual(r.reports, []);
  assert.deepEqual(r.attempts, []);
  assert.deepEqual(r.failures, [{ title: 'posts', problem: 'app crashed', attempt: 'head-2-retry-1' }]);
});

const failure = (title: string, side: 'base' | 'head', n = 1) => ({ title, side, n, error: `${title} broke`, log: `${side}-${n}-retry-1.log` });

test('tracker: tests that never fail are compared', () => {
  const t = testTracker(['posts', 'comments']);
  assert.deepEqual(t.record('base', []), []);
  assert.deepEqual(t.record('head', []), []);
  assert.deepEqual(t.active(), ['posts', 'comments']);
  assert.deepEqual(t.outcomes(), [{ title: 'posts', status: 'compared' }, { title: 'comments', status: 'compared' }]);
});

test('tracker: a test that passes on base and fails on head fails on head only, and runs no more', () => {
  const t = testTracker(['posts', 'albums']);
  t.record('base', []);
  assert.deepEqual(t.record('head', [failure('albums', 'head')]), ['albums']);
  assert.deepEqual(t.active(), ['posts']);
  assert.deepEqual(t.outcomes()[1], { title: 'albums', status: 'failed-on-head', failures: [{ side: 'head', n: 1, error: 'albums broke', log: 'head-1-retry-1.log' }] });
});

test('tracker: a test that fails on base still runs on head in that pair, then could not run, with both errors', () => {
  const t = testTracker(['posts', 'list']);
  assert.deepEqual(t.record('base', [failure('list', 'base')]), []);
  assert.deepEqual(t.active(), ['posts', 'list']);
  assert.deepEqual(t.record('head', [failure('list', 'head')]), ['list']);
  assert.deepEqual(t.active(), ['posts']);
  assert.deepEqual(t.outcomes()[1].status, 'could-not-run');
  assert.deepEqual(t.outcomes()[1].failures?.map((f) => f.side), ['base', 'head']);
});

test('tracker: a test that fails on base but passes on head could not run: there is no base to compare with', () => {
  const t = testTracker(['list']);
  t.record('base', [failure('list', 'base')]);
  assert.deepEqual(t.record('head', []), ['list']);
  assert.deepEqual(t.outcomes(), [{ title: 'list', status: 'could-not-run', failures: [{ side: 'base', n: 1, error: 'list broke', log: 'base-1-retry-1.log' }] }]);
});

test('tracker: a test that fails in a later pair is decided then; earlier pairs do not save it', () => {
  const t = testTracker(['posts']);
  t.record('base', []);
  t.record('head', []);
  t.record('base', []);
  assert.deepEqual(t.record('head', [failure('posts', 'head', 2)]), ['posts']);
  assert.equal(t.outcomes()[0].status, 'failed-on-head');
  assert.deepEqual(t.active(), []);
});
