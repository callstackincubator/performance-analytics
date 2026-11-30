import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { MeasureRecord } from '../../../report.ts';
import { labIntervalFromEnv, observerLine, observerMeta } from './observer.ts';

const it = (n: number, phase: 'warmup' | 'measured', runMs: number, windowMs: number | undefined, pass = true) =>
  ({ n, phase, run: { pass, ms: runMs, steps: [] }, reset: { pass: true, ms: 0, steps: [] }, ready: null, metrics: {}, windowMs }) as any;
const measure = (iterations: any[]): MeasureRecord => ({ name: 'm', iterations, aggregate: undefined as any, budgets: [] });

test('interval env: unset is the SDK default, junk or below the 100 ms floor throws', () => {
  assert.equal(labIntervalFromEnv({}), undefined);
  assert.equal(labIntervalFromEnv({ PERFKIT_LAB_INTERVAL_MS: '' }), undefined);
  assert.equal(labIntervalFromEnv({ PERFKIT_LAB_INTERVAL_MS: '250' }), 250);
  assert.throws(() => labIntervalFromEnv({ PERFKIT_LAB_INTERVAL_MS: '50' }), /at least 100/);
  assert.throws(() => labIntervalFromEnv({ PERFKIT_LAB_INTERVAL_MS: 'fast' }), /at least 100/);
});

test('window edge: windowMs minus run time, measured and passing iterations only, nearest-rank p50/p95', () => {
  const m = measure([it(0, 'warmup', 200, 900), it(1, 'measured', 200, 300), it(2, 'measured', 200, 500), it(3, 'measured', 200, 250), it(4, 'measured', 200, undefined), it(5, 'measured', 200, 900, false)]);
  const o = observerMeta(250, [m]);
  assert.deepEqual(o.windowEdge, { p50Ms: 100, p95Ms: 300, n: 3 });
  assert.equal(o.sampleIntervalMs, 250);
});

test('window edge never goes negative and is absent without windows', () => {
  assert.equal(observerMeta(100, [measure([it(0, 'measured', 200, 195)])]).windowEdge?.p50Ms, 0);
  assert.equal(observerMeta(100, [measure([])]).windowEdge, undefined);
});

test('calibrated cost exists for the intervals measured clean, not for the contaminated ones', () => {
  assert.equal(observerMeta(100, []).calibratedCpuPp, 0.2);
  assert.equal(observerMeta(250, []).calibratedCpuPp, 0.3);
  assert.equal(observerMeta(1000, []).calibratedCpuPp, undefined);
});

test('line says when the cost is not calibrated for the interval', () => {
  assert.match(observerLine({ sampleIntervalMs: 333 }), /lab sampler 333 ms · cost not calibrated/);
  assert.match(observerLine({ sampleIntervalMs: 250, calibratedCpuPp: 0.4, windowEdge: { p50Ms: 90, p95Ms: 200, n: 5 } }), /≤0.4 pp CPU \(calibrated\) · window \+90\/\+200 ms/);
});

test('Android: the app\'s own per-sample /proc read cost is recorded (rounded) and shown; with the Android calibration, not the iOS one', () => {
  const o = observerMeta(100, [measure([it(1, 'measured', 1000, 1100)])], { readUs: 842.6 });
  assert.equal(o.sampleReadUs, 843);
  assert.equal(o.calibratedCpuPp, 2.8); // the Android table, not iOS's 0.2
  assert.match(observerLine(o), /843 µs \/proc read per sample/);
  assert.equal(observerMeta(100, [], undefined).sampleReadUs, undefined);
});
