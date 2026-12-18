import test from 'node:test';
import assert from 'node:assert/strict';
import { aggregate, breachOp, checkBudgets, percentile, type Metrics } from './metrics.ts';

const m = (o: Partial<Metrics>): Metrics => ({ initialDisplay: 1, fullDisplay: 2, cpu: null, cpuTime: null, memory: null, jank: null, hitch: null, ...o });

test('percentile is nearest rank', () => {
  assert.equal(percentile([1, 2, 3, 4, 5], 50), 3);
  assert.equal(percentile([1, 2, 3, 4, 5], 95), 5);
});

test('aggregate ignores nulls; a metric with no values is null', () => {
  const agg = aggregate([m({ cpu: 10, memory: 100 }), m({ cpu: null, memory: 200 }), m({ cpu: 30, memory: 300 })]);
  assert.deepEqual(agg.cpu, { p50: 10, p95: 30 });
  assert.deepEqual(agg.memory, { p50: 200, p95: 300 });
  assert.deepEqual(agg.jank, { p50: null, p95: null });
});

test('aggregate does not trim outliers', () => {
  const agg = aggregate([1, 1, 1, 1, 500].map((cpu) => m({ cpu })));
  assert.equal(agg.cpu.p95, 500);
});

test('jank and hitch budgets are ceilings; p95 is the high tail', () => {
  const agg = aggregate([1, 2, 3, 4, 30].map((jank) => m({ jank })));
  assert.equal(agg.jank.p50, 3);
  assert.equal(agg.jank.p95, 30);
  const [p50, p95] = checkBudgets(agg, { jank: { p50: 5, p95: 20 } });
  assert.equal(p50.pass, true);
  assert.equal(p95.pass, false);
});

test('a budget on a metric with no value is skipped with a reason, never failed', () => {
  const agg = aggregate([m({ cpu: 10 })]);
  const checks = checkBudgets(agg, { jank: { p50: 5 }, cpu: { p95: 5 } });
  const jank = checks.find((c) => c.metric === 'jank')!;
  assert.equal(jank.actual, null);
  assert.equal(jank.pass, true);
  assert.match(jank.skipped ?? '', /no frames reported/);
  const cpu = checks.find((c) => c.metric === 'cpu')!;
  assert.equal(cpu.pass, false);
  assert.equal(cpu.skipped, undefined);
  assert.match(checkBudgets(agg, { memory: { p50: 1 } })[0].skipped ?? '', /no memory samples/);
});

test('breachOp: every metric is a ceiling today, so a failed budget reads `>`', () => {
  assert.equal(breachOp('memory'), '>');
  assert.equal(breachOp('cpu'), '>');
  assert.equal(breachOp('jank'), '>');
});
