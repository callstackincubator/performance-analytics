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

type Side = 'base' | 'head';
const failure = (title: string, side: Side, n = 1) => ({ title, error: `${title} broke`, log: `${side}-${n}-retry-1.log` });
/** Plays one launch of `side` #`n` over the tracker's active tests, with `failing` failing every attempt; returns the tests it decided. */
const play = (t: ReturnType<typeof testTracker>, side: Side, n: number, failing: string[] = []) =>
  t.record({ side, n, ran: t.active() }, failing.map((title) => failure(title, side, n)));
/** Plays `pairs` pairs: `failing[side][n]` lists the tests that fail launch `side` #`n`. */
const playPairs = (t: ReturnType<typeof testTracker>, pairs: number, failing: Partial<Record<Side, Record<number, string[]>>> = {}) => {
  for (let n = 1; n <= pairs; n++) for (const side of ['base', 'head'] as const) play(t, side, n, failing[side]?.[n]);
};

test('tracker: tests that never fail are compared', () => {
  const t = testTracker(['posts', 'comments']);
  assert.deepEqual(play(t, 'base', 1), []);
  assert.deepEqual(play(t, 'head', 1), []);
  assert.deepEqual(t.active(), ['posts', 'comments']);
  assert.deepEqual(t.toConfirm(), []);
  assert.deepEqual(t.outcomes(), [{ title: 'posts', status: 'compared' }, { title: 'comments', status: 'compared' }]);
});

test('tracker: one failed head launch decides nothing; the test runs on and is compared when it measures in the others', () => {
  const t = testTracker(['posts', 'startup']);
  playPairs(t, 2);
  play(t, 'base', 3);
  assert.deepEqual(play(t, 'head', 3, ['startup']), []);
  assert.deepEqual(t.active(), ['posts', 'startup']);
  // one more failure would be 2 of 4: not most of them, so there is nothing to confirm
  assert.deepEqual(t.toConfirm(), []);
  assert.deepEqual(t.outcomes()[1], { title: 'startup', status: 'compared' });
});

test('tracker: a test failing in two head launches, most of them, while base passes, fails on head only, and runs no more', () => {
  const t = testTracker(['posts', 'albums']);
  play(t, 'base', 1);
  assert.deepEqual(play(t, 'head', 1, ['albums']), []);
  play(t, 'base', 2);
  assert.deepEqual(play(t, 'head', 2, ['albums']), ['albums']);
  assert.deepEqual(t.active(), ['posts']);
  assert.deepEqual(t.outcomes()[1], {
    title: 'albums',
    status: 'failed-on-head',
    failures: [{ side: 'head', n: 1, error: 'albums broke', log: 'head-1-retry-1.log' }, { side: 'head', n: 2, error: 'albums broke', log: 'head-2-retry-1.log' }],
  });
});

test('tracker: two failed head launches that are not most of them decide nothing yet', () => {
  const t = testTracker(['posts']);
  playPairs(t, 4, { head: { 1: ['posts'], 4: ['posts'] } });
  assert.equal(t.outcomes()[0].status, 'compared');
  // failing a fifth would make 3 of 5
  assert.deepEqual(t.toConfirm(), [{ side: 'head', titles: ['posts'] }]);
});

test('tracker: two failed head launches of three fail on head only, whichever they are', () => {
  const t = testTracker(['posts']);
  playPairs(t, 2, { head: { 1: ['posts'] } });
  play(t, 'base', 3);
  assert.deepEqual(play(t, 'head', 3, ['posts']), ['posts']);
  assert.equal(t.outcomes()[0].status, 'failed-on-head');
});

test('tracker: a test that fails on both builds in one pair could not run at once, with both errors', () => {
  const t = testTracker(['posts', 'list']);
  assert.deepEqual(play(t, 'base', 1, ['list']), []);
  assert.deepEqual(t.active(), ['posts', 'list']);
  assert.deepEqual(play(t, 'head', 1, ['list']), ['list']);
  assert.deepEqual(t.active(), ['posts']);
  assert.equal(t.outcomes()[1].status, 'could-not-run');
  assert.deepEqual(t.outcomes()[1].failures?.map((f) => f.side), ['base', 'head']);
});

test('tracker: failures on both builds in different pairs are one-offs on each', () => {
  const t = testTracker(['list']);
  playPairs(t, 3, { base: { 1: ['list'] }, head: { 2: ['list'] } });
  assert.equal(t.outcomes()[0].status, 'compared');
});

test('tracker: one failed base launch decides nothing either; failing most base launches could not run', () => {
  const once = testTracker(['list']);
  playPairs(once, 3, { base: { 2: ['list'] } });
  assert.deepEqual(once.outcomes(), [{ title: 'list', status: 'compared' }]);

  const most = testTracker(['list']);
  playPairs(most, 1, { base: { 1: ['list'] } });
  assert.deepEqual(play(most, 'base', 2, ['list']), ['list']);
  assert.deepEqual(most.outcomes(), [{
    title: 'list',
    status: 'could-not-run',
    failures: [{ side: 'base', n: 1, error: 'list broke', log: 'base-1-retry-1.log' }, { side: 'base', n: 2, error: 'list broke', log: 'base-2-retry-1.log' }],
  }]);
  assert.deepEqual(most.active(), []);
});

test('tracker: a failure one more launch would decide is confirmed by that launch, of that build only', () => {
  const t = testTracker(['posts', 'startup']);
  playPairs(t, 1, { head: { 1: ['startup'] } });
  assert.deepEqual(t.toConfirm(), [{ side: 'head', titles: ['startup'] }]);

  const failsAgain = testTracker(['startup']);
  playPairs(failsAgain, 1, { head: { 1: ['startup'] } });
  assert.deepEqual(failsAgain.record({ side: 'head', n: 2, ran: ['startup'] }, [failure('startup', 'head', 2)]), ['startup']);
  assert.equal(failsAgain.outcomes()[0].status, 'failed-on-head');

  const passes = testTracker(['startup']);
  playPairs(passes, 1, { head: { 1: ['startup'] } });
  assert.deepEqual(passes.record({ side: 'head', n: 2, ran: ['startup'] }, []), []);
  assert.equal(passes.outcomes()[0].status, 'compared');
});

test('tracker: a confirmation launch records only the tests it ran', () => {
  const t = testTracker(['posts', 'startup']);
  playPairs(t, 1, { base: { 1: ['startup'] } });
  assert.deepEqual(t.toConfirm(), [{ side: 'base', titles: ['startup'] }]);
  t.record({ side: 'base', n: 2, ran: ['startup'] }, [failure('posts', 'base', 2)]);
  assert.equal(t.outcomes()[0].status, 'compared');
});
