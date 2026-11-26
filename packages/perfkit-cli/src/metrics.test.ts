import test from 'node:test';
import assert from 'node:assert/strict';
import { aggregate, breachOp, checkBudgets, fakeMetrics, percentile, type Metrics } from './metrics.ts';

const m = (o: Partial<Metrics>): Metrics => ({ initialDisplay: 1, fullDisplay: 2, cpu: null, memory: null, fps: null, ...o });

test('fakeMetrics only generates the display metrics, deterministically', () => {
  const a = fakeMetrics('x', 1, 100);
  assert.deepEqual(Object.keys(a).sort(), ['fullDisplay', 'initialDisplay']);
  assert.deepEqual(a, fakeMetrics('x', 1, 100));
});

test('percentile is nearest rank', () => {
  assert.equal(percentile([1, 2, 3, 4, 5], 50), 3);
  assert.equal(percentile([1, 2, 3, 4, 5], 95), 5);
});

test('aggregate ignores nulls; a metric with no values is null', () => {
  const agg = aggregate([m({ cpu: 10, memory: 100 }), m({ cpu: null, memory: 200 }), m({ cpu: 30, memory: 300 })]);
  assert.deepEqual(agg.cpu, { p50: 10, p95: 30 });
  assert.deepEqual(agg.memory, { p50: 200, p95: 300 });
  assert.deepEqual(agg.fps, { p50: null, p95: null });
});

test('aggregate does not trim outliers', () => {
  const agg = aggregate([1, 1, 1, 1, 500].map((cpu) => m({ cpu })));
  assert.equal(agg.cpu.p95, 500);
});

test('fps budgets are floors and fps p95 is the low tail', () => {
  const agg = aggregate([60, 59, 58, 57, 30].map((fps) => m({ fps })));
  assert.equal(agg.fps.p50, 58);
  assert.equal(agg.fps.p95, 30);
  const [p50, p95] = checkBudgets(agg, { fps: { p50: 55, p95: 45 } });
  assert.equal(p50.pass, true);
  assert.equal(p95.pass, false);
});

test('a budget on a metric with no value is skipped with a reason, never failed', () => {
  const agg = aggregate([m({ cpu: 10 })]);
  const checks = checkBudgets(agg, { fps: { p50: 55 }, cpu: { p95: 5 } });
  const fps = checks.find((c) => c.metric === 'fps')!;
  assert.equal(fps.actual, null);
  assert.equal(fps.pass, true);
  assert.match(fps.skipped ?? '', /physical device/);
  const cpu = checks.find((c) => c.metric === 'cpu')!;
  assert.equal(cpu.pass, false);
  assert.equal(cpu.skipped, undefined);
  assert.match(checkBudgets(agg, { memory: { p50: 1 } })[0].skipped ?? '', /no memory samples/);
});

test('breachOp: a failed ceiling reads `>`, a failed fps floor reads `<`', () => {
  assert.equal(breachOp('memory'), '>');
  assert.equal(breachOp('cpu'), '>');
  assert.equal(breachOp('fps'), '<');
});
