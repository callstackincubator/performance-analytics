import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PerfReport } from './report.ts';
import { checkSmoke } from './smoke-check.ts';

const value = (p50: number | null) => ({ p50, p95: p50 });
const iteration = (phase: string, pass = true) => ({ phase, run: { pass } });
const aggregate = { initialDisplay: value(40), fullDisplay: value(60), cpu: value(50), memory: value(100), jank: value(0), hitch: value(0) };
const measure = (over = {}) => ({ name: 'open', iterations: [iteration('warmup'), iteration('measured'), iteration('measured')], aggregate, ...over });
const report = (over = {}) => ({ title: 'comments', status: 'passed', iterations: { warmup: 1, measured: 2 }, plannedRuns: 1, runs: [{ run: 0, measures: [measure()] }], ...over }) as unknown as PerfReport;
const check = (reports: PerfReport[], over = {}) => checkSmoke(reports, { exitStatus: 0, expectedTests: 1, ...over });

test('passes when every iteration finished and every metric has a value, zero included', () => {
  assert.deepEqual(check([report()]), { ok: true, problems: [], budgetFailures: [] });
});

test('a breached budget is listed but is no setup problem, and does not hide one', () => {
  const error = 'budgets: open: cpu.p50 56.2 > 40';
  assert.deepEqual(check([report({ status: 'failed', error })], { exitStatus: 1 }), { ok: true, problems: [], budgetFailures: [`comments: ${error}`] });
  const runs = [{ run: 0, measures: [measure({ aggregate: { ...aggregate, cpu: value(null) } })] }];
  assert.deepEqual(check([report({ status: 'failed', error, runs })], { exitStatus: 1 }).problems, ['comments › open (launch 1): no value for cpu']);
});

test('every way to measure too little is a problem', () => {
  const failing = [iteration('warmup'), iteration('measured'), iteration('measured', false)];
  for (const [reports, exitStatus, problems] of [
    [[], 2, ['0 of 1 tests wrote a report']],
    [[report({ plannedRuns: 2, runs: [{ run: 0, measures: [] }] })], 0, ['comments: 1 of 2 launches reported', 'comments (launch 1): nothing was measured']],
    [[report({ runs: [{ run: 0, measures: [measure({ iterations: failing })] }] })], 0, ['comments › open (launch 1): 1 of 2 measured iterations passed']],
    [[report({ status: 'failed', error: 'element not found' })], 1, ['comments: element not found']],
    [[report()], 1, ['perfkit-cli exited with 1 but its reports show no failure']],
  ] as [PerfReport[], number, string[]][]) assert.deepEqual(check(reports, { exitStatus }).problems, problems);
});

test('a display is only missing when the test should have one', () => {
  const start = { ...iteration('measured'), displayStart: 'launch' };
  const withDisplays = (initialDisplay: number | null, over = {}) =>
    check([report({ runs: [{ run: 0, measures: [measure({ iterations: [start, { ...start, ...over }], aggregate: { ...aggregate, initialDisplay: value(initialDisplay), fullDisplay: value(null) } })] }] })]).problems;
  assert.deepEqual(withDisplays(900), []);
  assert.deepEqual(withDisplays(null), ['comments › open (launch 1): no value for initialDisplay']);
  assert.deepEqual(withDisplays(900, { displayNote: "no 'home.lcp' event in the window" }), ["comments › open (launch 1): no 'home.lcp' event in the window"]);
});
