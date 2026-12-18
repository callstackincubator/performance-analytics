import assert from 'node:assert/strict';
import { test } from 'node:test';
import { captureLimits, decideReference, mergeBudgetValue, roundingStep, withHeadroom } from './budget-capture.ts';
import type { Metrics } from './metrics.ts';
import type { RunDevice } from './reference-device.ts';

const m = (o: Partial<Metrics>): Metrics => ({ initialDisplay: null, fullDisplay: null, cpu: null, cpuTime: null, memory: null, jank: null, hitch: null, ...o });
const sim17: RunDevice = { platform: 'ios', kind: 'simulator', name: 'iPhone 17', id: 'UDID-1', os: 'iOS 26.0' };
const sim17pro: RunDevice = { platform: 'ios', kind: 'simulator', name: 'iPhone 17 Pro', id: 'UDID-2', os: 'iOS 26.0' };

test('headroom is added then rounded UP to the metric step', () => {
  assert.equal(withHeadroom('memory', 65.3, 20), 79); // 78.36 -> 79 MB
  assert.equal(withHeadroom('cpu', 31.2, 20), 38); // 37.44 -> 38 %
  assert.equal(withHeadroom('fullDisplay', 1000, 20), 1200);
  assert.equal(withHeadroom('fullDisplay', 1033, 20), 1250); // >= 1000 ms: steps of 50
  assert.equal(withHeadroom('initialDisplay', 412, 20), 500); // 494.4 -> 500 (steps of 10)
  assert.equal(withHeadroom('initialDisplay', 60, 20), 75); // 72 -> 75 (steps of 5)
  assert.equal(withHeadroom('jank', 1.1, 20), 1.5);
  assert.equal(withHeadroom('hitch', 2.2, 0), 3);
});

test('no float noise and no budget of zero', () => {
  assert.equal(withHeadroom('jank', 0, 20), 0.5);
  assert.equal(withHeadroom('cpu', 0, 20), 1);
  assert.equal(withHeadroom('jank', 2.5, 0), 2.5); // exact multiples stay put
  assert.equal(roundingStep('memory', 500), 1);
});

test('limits pool every sample of every run, add headroom, and p95 never undercuts p50', () => {
  const samples = [10, 12, 14, 16, 18, 20, 22, 24, 26, 28].map((cpu) => ({ measure: 'open', metrics: m({ cpu, memory: 100 }) }));
  const { limits, measured, skipped } = captureLimits(samples, 20);
  assert.deepEqual(measured.cpu, { p50: 18, p95: 28 }); // nearest rank over the pooled samples
  assert.deepEqual(limits.cpu, { p50: 22, p95: 34 }); // 21.6 -> 22, 33.6 -> 34
  assert.deepEqual(limits.memory, { p50: 120, p95: 120 });
  assert.deepEqual(skipped.map((s) => s.metric), ['initialDisplay', 'fullDisplay', 'cpuTime', 'jank', 'hitch']); // cpuTime: no app start here
});

test('metrics with no data are skipped with a reason, not written as zero', () => {
  const { limits, skipped } = captureLimits([{ measure: 'a', metrics: m({ cpu: 5 }) }], 20);
  assert.equal(limits.hitch, undefined);
  assert.match(skipped.find((s) => s.metric === 'hitch')!.why, /no frames/);
  assert.match(skipped.find((s) => s.metric === 'fullDisplay')!.why, /perf\.display/);
});

test('several measures: the worst of them per stat', () => {
  const samples = [
    ...[10, 10, 10].map((cpu) => ({ measure: 'a', metrics: m({ cpu }) })),
    ...[30, 30, 30].map((cpu) => ({ measure: 'b', metrics: m({ cpu }) })),
  ];
  assert.deepEqual(captureLimits(samples, 0).limits.cpu, { p50: 30, p95: 30 });
});

test('platform-independent budget becomes { ios: new, android: old }', () => {
  assert.deepEqual(mergeBudgetValue({ p50: 50, p95: 70 }, 'ios', { p50: 38, p95: 44 }), { ios: { p50: 38, p95: 44 }, android: { p50: 50, p95: 70 } });
  assert.deepEqual(mergeBudgetValue({ p95: 70 }, 'android', { p50: 1, p95: 2 }), { android: { p50: 1, p95: 2 }, ios: { p95: 70 } });
});

test('per-platform budget: only this platform changes; no budget: only this platform is written', () => {
  const had = { ios: { p50: 1, p95: 2 }, android: { p50: 5, p95: 6 } };
  assert.deepEqual(mergeBudgetValue(had, 'ios', { p50: 3, p95: 4 }), { ios: { p50: 3, p95: 4 }, android: { p50: 5, p95: 6 } });
  assert.deepEqual(mergeBudgetValue({ android: { p50: 5, p95: 6 } }, 'ios', { p50: 3, p95: 4 }), { android: { p50: 5, p95: 6 }, ios: { p50: 3, p95: 4 } });
  assert.deepEqual(mergeBudgetValue(undefined, 'ios', { p50: 3, p95: 4 }), { ios: { p50: 3, p95: 4 } });
});

test('reference device not set: write the device from the run (never typed)', () => {
  const d = decideReference(undefined, sim17, false);
  assert.equal(d.action, 'write');
  assert.deepEqual(d.action === 'write' && d.device, { ios: { name: 'iPhone 17', kind: 'simulator', os: 'iOS 26.0' } });
});

test('same reference device: numbers only, perf.device untouched', () => {
  const d = decideReference({ name: 'iPhone 17', kind: 'simulator' }, sim17, false);
  assert.equal(d.action, 'numbers-only');
});

test('same device, other OS: numbers only, with the OS warning', () => {
  const d = decideReference({ name: 'iPhone 17', kind: 'simulator', os: 'iOS 18.0' }, sim17, false);
  assert.equal(d.action, 'numbers-only');
  assert.match(d.action === 'numbers-only' ? d.warnings[0] : '', /iOS 18\.0/);
});

test('different reference device: refused with the way out, unless --replace-reference', () => {
  const ref = { name: 'iPhone 17', kind: 'simulator' as const };
  const refused = decideReference(ref, sim17pro, false, 'posts');
  assert.equal(refused.action, 'refuse');
  assert.match(refused.action === 'refuse' ? refused.message : '', /--replace-reference/);
  assert.match(refused.action === 'refuse' ? refused.message : '', /iPhone 17 \(simulator\)/);
  const replaced = decideReference(ref, sim17pro, true);
  assert.equal(replaced.action, 'replace');
  assert.deepEqual(replaced.action === 'replace' && replaced.device, { ios: { name: 'iPhone 17 Pro', kind: 'simulator', os: 'iOS 26.0' } });
});

test('same name but another kind is a different reference', () => {
  assert.equal(decideReference({ name: 'Pixel 8', kind: 'device' }, { platform: 'android', kind: 'emulator', name: 'Pixel 8', id: 'emulator-5554' }, false).action, 'refuse');
});

test('a device with no name cannot become a reference', () => {
  assert.equal(decideReference(undefined, { platform: 'ios', kind: 'simulator', id: 'x' }, false).action, 'refuse');
});

test('budget capture arguments', async () => {
  const { parseBudgetCaptureArgs } = await import('./args.ts');
  assert.deepEqual(parseBudgetCaptureArgs(['ios', 'posts', '--runs', '8', '--headroom=15', '--device', 'iPhone 17', '--replace-reference', '--dry-run']), { platform: 'ios', filters: ['posts'], runs: 8, headroom: 15, device: 'iPhone 17', replaceReference: true, dryRun: true });
  assert.deepEqual(parseBudgetCaptureArgs([]), { filters: [], replaceReference: false, dryRun: false });
  assert.match(String(parseBudgetCaptureArgs(['--runs', '0'])), /--runs/);
  assert.match(String(parseBudgetCaptureArgs(['--headroom', '-5'])), /--headroom/);
  assert.match(String(parseBudgetCaptureArgs(['--device'])), /needs a value/);
  assert.match(String(parseBudgetCaptureArgs(['--nope'])), /unknown option/);
});
