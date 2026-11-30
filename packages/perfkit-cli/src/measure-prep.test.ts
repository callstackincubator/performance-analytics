import assert from 'node:assert/strict';
import { test } from 'node:test';
import { withLabState, reportWarnings, iosProfileMeta, type DeviceMeta } from './device-meta.ts';
import type { EnvResult } from './env-run.ts';
import type { EnvironmentConfig } from './environment.ts';
import { MeasuringPrep } from './measure-prep.ts';
import { mergeRun, renderMarkdown, type PerfReport } from './report.ts';
import type { LabWireState } from './core/metrics/lab/state.ts';

const snapState = (over: Partial<LabWireState> = {}): LabWireState => ({ id: 1, tag: 'before', tm: 1, thermal: 0, lowPower: false, batteryState: 'unplugged', network: 'wifi', idleTimerDisabled: true, ...over });

/** Fake clock and thermal source. `thermalAt(ms since start)` is the phone's state; sleeping advances the clock, never waits. */
function rig(thermalAt: (ms: number) => number, cfg: EnvironmentConfig | undefined, env: Record<string, string | undefined> = {}) {
  let t = 5000;
  const stats = { sleeps: 0, snapshots: 0, logs: [] as string[] };
  const results: EnvResult[] | undefined = cfg ? [] : undefined;
  const prep = new MeasuringPrep({
    thermal: () => ({ value: thermalAt(t - 5000), at: t }),
    snapshot: async () => { stats.snapshots++; return snapState({ thermal: thermalAt(t - 5000) }); },
    now: () => t,
    sleep: async (ms) => { stats.sleeps++; t += ms; },
    log: (m) => stats.logs.push(m),
    iosDevice: true, cfg, results, env,
  });
  return { prep, stats, results, elapsed: () => t - 5000 };
}

test('wait: fair, fair, then nominal makes the run wait, then measure; the record has start state, time waited and end state', async () => {
  const r = rig((ms) => (ms < 1000 ? 1 : 0), { cooldown: { timeoutMs: 120000 } });
  await r.prep.ensure();
  assert.deepEqual(r.prep.cooldown, { timeoutMs: 120000, outcome: 'cooled', startState: 'fair', endState: 'nominal', waitedMs: 1000 });
  assert.equal(r.stats.snapshots, 1, 'the "before" snapshot is taken after the wait');
  assert.equal(r.prep.before?.thermal, 0, '... so it reads the state measuring begins in');
  assert.match(r.stats.logs.join('\n'), /cooled fair → nominal in 1 s/);
});

test('timeout under warn: stuck at fair past timeoutMs measures anyway; the warning reaches report.md and the JSON', async () => {
  const r = rig(() => 1, { cooldown: { timeoutMs: 3000 }, enforce: 'warn' });
  await r.prep.ensure(); // does not throw
  assert.equal(r.prep.cooldown?.outcome, 'timed-out');
  assert.equal(r.prep.cooldown?.startState, 'fair');
  assert.ok(r.prep.cooldown!.waitedMs >= 3000);
  assert.equal(r.stats.snapshots, 1, 'it went on to measure');
  assert.match(r.stats.logs.join('\n'), /warning, measuring anyway.*cooldown timed out after 3 s/);
  const meta: DeviceMeta = { ...withLabState({ profile: iosProfileMeta({}) }, r.prep.before, r.prep.before), cooldown: r.prep.cooldown };
  assert.match(reportWarnings(meta).join('\n'), /cooldown timed out after 3 s \(3 s allowed\): thermal state was fair when waiting started and fair when measuring began/);
  const rep = { title: 't', startedAt: 's', durationMs: 1, status: 'passed', device: 'd', build: 'release', metricSources: [], platform: 'ios', deviceMeta: meta, iterations: { warmup: 0, measured: 0 }, setup: { steps: [] }, mocks: [], measures: [] } as unknown as PerfReport;
  assert.match(renderMarkdown([rep]), /> \*\*warning:\*\* cooldown timed out after 3 s/);
  assert.equal(JSON.parse(JSON.stringify(rep)).deviceMeta.cooldown.outcome, 'timed-out');
});

test('timeout under enforce fail (explicit, or auto with CI set): the test fails before measuring', async () => {
  for (const [cfg, env] of [[{ cooldown: { timeoutMs: 2000 }, enforce: 'fail' }, {}], [{ cooldown: { timeoutMs: 2000 } }, { CI: '1' }], [{ cooldown: { timeoutMs: 2000 }, enforce: 'auto' }, { CI: 'true' }]] as const) {
    const r = rig(() => 2, cfg as EnvironmentConfig, env);
    await assert.rejects(r.prep.ensure(), /cooldown timed out.*serious when waiting started.*not measuring \(enforce: 'fail'\)/);
    assert.equal(r.stats.snapshots, 0, 'nothing was measured or snapshotted');
  }
  // auto without CI warns
  const w = rig(() => 2, { cooldown: { timeoutMs: 2000 } }, {});
  await w.prep.ensure();
  assert.equal(w.prep.cooldown?.outcome, 'timed-out');
});

test('no cooldown option: nothing waits even when the phone is hot, and the state is still recorded', async () => {
  const r = rig(() => 3, { screen: 'awake' });
  await r.prep.ensure();
  assert.equal(r.stats.sleeps, 0);
  assert.equal(r.elapsed(), 0);
  assert.equal(r.prep.cooldown, undefined);
  assert.equal(r.prep.before?.thermal, 3, 'recorded');
  const none = rig(() => 3, undefined);
  await none.prep.ensure();
  assert.equal(none.stats.sleeps, 0);
  assert.equal(none.prep.before?.thermal, 3);
});

test('never a wait between iterations or measures: ensure() waits once per run, however often measure() calls it', async () => {
  const r = rig(() => 1, { cooldown: { timeoutMs: 4000 }, enforce: 'warn' });
  await r.prep.ensure();
  const sleeps = r.stats.sleeps;
  const at = r.elapsed();
  for (let i = 0; i < 50; i++) await r.prep.ensure(); // 50 iterations / measures later, the phone still fair
  assert.equal(r.stats.sleeps, sleeps);
  assert.equal(r.elapsed(), at);
  assert.equal(r.stats.snapshots, 1);
});

test('perf.runs(3): each run is its own prep, so each waits (or skips) on its own, and every run keeps its record in the JSON', async () => {
  const states = [1, 0, 1]; // phone warm, already nominal, warm again
  const runs = [];
  let merged: PerfReport | undefined;
  for (let i = 0; i < 3; i++) {
    const r = rig((ms) => (states[i] === 1 && ms < 2000 ? 1 : 0), { cooldown: { timeoutMs: 60000 } });
    await r.prep.ensure();
    runs.push(r.prep.cooldown);
    const meta: DeviceMeta = { ...withLabState({ profile: iosProfileMeta({}) }, r.prep.before, r.prep.before), cooldown: r.prep.cooldown };
    const cur = { title: 't', startedAt: `s${i}`, durationMs: 1, status: 'passed', device: 'd', build: 'release', metricSources: [], platform: 'ios', deviceMeta: meta, iterations: { warmup: 0, measured: 0 }, setup: { steps: [] }, mocks: [], measures: [] } as unknown as PerfReport;
    merged = mergeRun(merged, cur, i, 3);
  }
  assert.deepEqual(runs.map((c) => [c?.outcome, c?.startState, c?.waitedMs]), [['cooled', 'fair', 2000], ['nominal-at-start', 'nominal', 0], ['cooled', 'fair', 2000]]);
  const json = JSON.parse(JSON.stringify(merged));
  assert.deepEqual(json.runs.map((x: any) => x.deviceMeta.cooldown.outcome), ['cooled', 'nominal-at-start', 'cooled']);
  const md = renderMarkdown([merged!]);
  assert.equal((md.match(/- cooldown \(timeout 60 s\)/g) ?? []).length, 3);
});

test('in-app environment checks run after the wait; a failing one stops the run under fail, warns otherwise', async () => {
  const hot = (over: object) => ({ thermal: () => ({ value: 0, at: 1 }), snapshot: async () => snapState(over), now: () => 1, sleep: async () => {}, log: () => {}, iosDevice: true });
  const bad = { screen: 'awake', lowPower: 'off', enforce: 'fail' } as EnvironmentConfig;
  const results: EnvResult[] = [];
  await assert.rejects(new MeasuringPrep({ ...hot({ idleTimerDisabled: false, lowPower: true }), cfg: bad, results }).ensure(), /screen: did not take.*lowPower: did not take/s);
  assert.deepEqual(results.map((x) => x.status), ['failed', 'failed'], 'the outcomes are recorded even though it failed');
  const warn: EnvResult[] = [];
  await new MeasuringPrep({ ...hot({ lowPower: true }), cfg: { lowPower: 'off', enforce: 'warn' }, results: warn }).ensure();
  assert.equal(warn[0].status, 'failed');
});

// ---- Android (ticket 4.4): same wait, same rules, PowerManager's scale (0 none, 1 light, 2 moderate, 3 severe, ...)

function androidRig(thermalAt: (ms: number) => number, cfg: EnvironmentConfig | undefined, env: Record<string, string | undefined> = {}) {
  let t = 5000;
  const stats = { sleeps: 0, snapshots: 0, logs: [] as string[] };
  const results: EnvResult[] | undefined = cfg ? [] : undefined;
  const prep = new MeasuringPrep({
    thermal: () => ({ value: thermalAt(t - 5000), at: t }),
    snapshot: async () => { stats.snapshots++; return snapState({ thermal: thermalAt(t - 5000), idleTimerDisabled: undefined }); },
    now: () => t,
    sleep: async (ms) => { stats.sleeps++; t += ms; },
    log: (m) => stats.logs.push(m),
    iosDevice: false, cooldownDevice: true, platform: 'android', cfg, results, env,
  });
  return { prep, stats, results, elapsed: () => t - 5000 };
}

test('android wait: moderate, then none makes the run wait once; states are named on the Android scale', async () => {
  const r = androidRig((ms) => (ms < 2000 ? 2 : 0), { cooldown: { timeoutMs: 120000 } });
  await r.prep.ensure();
  assert.deepEqual(r.prep.cooldown, { timeoutMs: 120000, outcome: 'cooled', startState: 'moderate', endState: 'none', waitedMs: 2000 });
  assert.equal(r.stats.snapshots, 1, 'the "before" snapshot comes after the wait');
  assert.match(r.stats.logs.join('\n'), /cooled moderate → none in 2 s/);
});

test('android wait: severe (3) is a state to wait out, not an unknown one; emergency (5) is named', async () => {
  const r = androidRig(() => 5, { cooldown: { timeoutMs: 1000 }, enforce: 'warn' });
  await r.prep.ensure();
  assert.equal(r.prep.cooldown?.startState, 'emergency');
  assert.equal(r.prep.cooldown?.outcome, 'timed-out');
});

test('android timeout under warn measures anyway with the warning; under fail it throws before anything is measured', async () => {
  const warn = androidRig(() => 1, { cooldown: { timeoutMs: 3000 }, enforce: 'warn' });
  await warn.prep.ensure();
  assert.equal(warn.prep.cooldown?.outcome, 'timed-out');
  assert.ok(warn.prep.cooldown!.waitedMs >= 3000);
  assert.equal(warn.stats.snapshots, 1, 'it went on to measure');
  assert.match(warn.stats.logs.join('\n'), /warning, measuring anyway.*cooldown timed out after 3 s.*light when waiting started and light when measuring began/);
  const fail = androidRig(() => 1, { cooldown: { timeoutMs: 3000 }, enforce: 'fail' });
  await assert.rejects(fail.prep.ensure(), /cooldown timed out after 3 s.*not measuring \(enforce: 'fail'\)/);
  assert.equal(fail.stats.snapshots, 0, 'nothing was measured');
});

test('android cooldown skip: already none waits nothing, and later measures never wait again', async () => {
  const r = androidRig(() => 0, { cooldown: { timeoutMs: 120000 } });
  await r.prep.ensure();
  assert.equal(r.prep.cooldown?.outcome, 'nominal-at-start');
  assert.equal(r.prep.cooldown?.waitedMs, 0);
  assert.equal(r.stats.sleeps, 0);
  await r.prep.ensure(); // measure() calls this before every loop
  assert.equal(r.stats.snapshots, 1, 'once per run');
});

test('android: no cooldown requested means no wait; in-app environment results stay iOS-only (Android applies its options over adb)', async () => {
  const r = androidRig(() => 2, { lowPower: 'off', screen: 'awake' });
  await r.prep.ensure();
  assert.equal(r.prep.cooldown, undefined);
  assert.equal(r.stats.sleeps, 0);
  assert.deepEqual(r.results, []);
  assert.equal(r.prep.before?.thermal, 2);
});
