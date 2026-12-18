import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderHtml } from './html.ts';
import { aggregate, checkBudgets, type Metrics } from './metrics.ts';
import { crossRunFailures, mergeRun, renderMarkdown, type MeasureRecord, type PerfReport } from './report.ts';
import { matchReference, type RunDevice } from './reference-device.ts';
import { renderCliSummary } from './summary.ts';

const met = (fullDisplay: number): Metrics => ({ initialDisplay: 1, fullDisplay, cpu: null, cpuTime: null, memory: null, jank: null, hitch: null });
const agg = aggregate([met(480), met(900)]);
const REASON = 'reference device Pixel 8, ran on Pixel 6: budgets not enforced';

test('checkBudgets: a failing budget is neither pass nor fail off the reference device, and keeps its value and limit', () => {
  const enforced = checkBudgets(agg, { fullDisplay: { p95: 800 } });
  assert.deepEqual([enforced[0].pass, enforced[0].notEnforced], [false, undefined]);
  const off = checkBudgets(agg, { fullDisplay: { p95: 800 } }, REASON);
  assert.deepEqual(off[0], { metric: 'fullDisplay', stat: 'p95', limit: 800, actual: 900, pass: true, notEnforced: REASON });
});

function report(device: RunDevice, reference?: string): PerfReport {
  const m = matchReference({ name: 'Pixel 8', kind: 'device' }, device);
  const ph = { pass: true, ms: 1, steps: [] };
  const it = (n: number, v: number) => ({ n, phase: 'measured' as const, run: ph, reset: ph, ready: null, metrics: met(v) });
  const measure: MeasureRecord = {
    name: 'open', iterations: [it(1, 480), it(2, 900)], aggregate: agg,
    budgets: checkBudgets(agg, { fullDisplay: { p95: 800 } }, m.enforced ? undefined : m.message),
  };
  const failed = measure.budgets.some((b) => !b.pass);
  return {
    title: 't', startedAt: '2026-01-01T00:00:00Z', durationMs: 1500, status: failed ? 'failed' : 'passed', device: device.name ?? '', build: 'release', metricSources: [],
    runDevice: device, reference: reference === undefined ? { device: { name: 'Pixel 8', kind: 'device' }, enforced: m.enforced, message: m.message, warnings: m.warnings } : undefined,
    iterations: { warmup: 1, measured: 1 }, setup: { steps: [] }, mocks: [], measures: [measure],
  } as unknown as PerfReport;
}
const pixel8: RunDevice = { platform: 'android', kind: 'device', name: 'Pixel 8', model: 'Pixel 8' };
const pixel6: RunDevice = { platform: 'android', kind: 'device', name: 'Pixel 6', model: 'Pixel 6' };

test('on the reference device the failing budget fails the report; elsewhere it passes with "not enforced"', () => {
  assert.equal(report(pixel8).status, 'failed');
  assert.equal(report(pixel6).status, 'passed');
});

test('console summary: not enforced is shown, with the warning, and no ✗', () => {
  const out = renderCliSummary(report(pixel6), { color: false });
  assert.match(out, /⚠ reference device Pixel 8, ran on Pixel 6: budgets not enforced/);
  assert.match(out, /– fullDisplay\.p95 <= 800 +900 +not enforced/);
  assert.ok(!out.includes('✗'));
  assert.match(renderCliSummary(report(pixel8), { color: false }), /✗ fullDisplay\.p95/);
});

test('html and markdown report: not enforced badge, reference line, no failure count', () => {
  const html = renderHtml([report(pixel6)], []);
  assert.match(html, /not enforced/);
  assert.match(html, /reference device Pixel 8, ran on Pixel 6/);
  assert.doesNotMatch(html, /budgets <b class="bad">/);
  const md = renderMarkdown([report(pixel6)]);
  assert.match(md, /not enforced/);
  assert.match(md, /> \*\*warning:\*\* reference device Pixel 8, ran on Pixel 6/);
  assert.match(renderMarkdown([report(pixel8)]), /✗/);
});

test('the JSON report records which device ran and which is the reference', () => {
  const json = JSON.parse(JSON.stringify(report(pixel6)));
  assert.equal(json.runDevice.name, 'Pixel 6');
  assert.deepEqual(json.reference.device, { name: 'Pixel 8', kind: 'device' });
  assert.equal(json.reference.enforced, false);
  assert.equal(json.measures[0].budgets[0].notEnforced, REASON);
});

test('several runs: pooled budgets stay not enforced and never fail the test (exit code)', () => {
  const r0 = report(pixel6);
  const merged = mergeRun(mergeRun(undefined, r0, 0, 2), report(pixel6), 1, 2);
  assert.equal(merged.status, 'passed');
  assert.deepEqual(crossRunFailures(merged.crossRun), []);
  assert.ok(merged.crossRun![0].budgets.pooled.every((b) => b.notEnforced));
  // the same runs on the reference device do fail
  const onRef = mergeRun(mergeRun(undefined, report(pixel8), 0, 2), report(pixel8), 1, 2);
  assert.equal(onRef.status, 'failed');
});
