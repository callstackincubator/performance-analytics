import assert from 'node:assert/strict';
import { planEnvironment } from './environment-capabilities.ts';
import { test } from 'node:test';
import { androidProfileMeta, androidStateMeta, compareWarnings, deviceLine, environmentRecord, iosProfileMeta, reportWarnings, runDeviceNotes, valueOf, withLabState, type DeviceMeta } from './device-meta.ts';
import type { LabWireState } from './core/metrics/lab/state.ts';
import { readDeviceEnd, readDeviceStart } from './device-meta-probe.ts';
import { ANDROID_PROBES } from './doctor-probe.ts';
import type { Probes } from './doctor.ts';
import { renderHtml } from './html.ts';
import { renderMarkdown, type PerfReport } from './report.ts';
import { renderCliSummary, renderCompareWarnings } from './summary.ts';

const ok = (out: string) => ({ ok: true as const, out });
const thermal = (status: number, skin: number) => `Thermal Status: ${status}\nCached temperatures:\n\tTemperature{mValue=${skin}, mType=3, mName=SKIN, mStatus=0}\n\tTemperature{mValue=31.5, mType=2, mName=BAT, mStatus=0}\n\tTemperature{mValue=44.2, mType=1, mName=AP, mStatus=0}\n`;
const CPU_CAPPED = 'cpu0 1785600 1785600\ncpu1 1785600 1785600\ncpu4 2496000 1651200\ncpu5 2496000 1651200\ncpu7 2995200 2169600\n';
const CPU_FREE = 'cpu0 1785600 1785600\ncpu4 2496000 2496000\ncpu7 2995200 2995200\n';
const probes = (o: { status?: number; skin?: number; lowPower?: string; cpu?: string } = {}): Probes => ({
  model: ok('SM-S908E\n'), release: ok('15\n'), meminfo: ok('MemTotal:       11473784 kB\n'), protect_battery: ok('1\n'),
  cpu: ok(o.cpu ?? CPU_CAPPED), thermal: ok(thermal(o.status ?? 0, o.skin ?? 36.1)), low_power: ok(o.lowPower ?? '0\n'),
  battery: ok('Current Battery Service state:\n  AC powered: false\n  USB powered: true\n  status: 4\n  level: 80\n'),
});
/** The app's Android snapshot (ticket 4.4): saver, battery and the rest come from here, temperatures and caps from the adb probes. */
const aw = (o: Partial<LabWireState> = {}): LabWireState => ({ id: 1, tag: 'before', tm: 1, thermal: 0, lowPower: false, batteryLevel: 0.8, batteryState: 'unplugged', brightness: 0.5, availMemBytes: 3145728000, physMemBytes: 11748134912, maxFps: 120, network: 'wifi', reduceMotion: false, ...o });
const meta = (before: Probes, after?: Probes, wb: Partial<LabWireState> = {}, wa: Partial<LabWireState> = {}): DeviceMeta => {
  const m: DeviceMeta = { profile: androidProfileMeta(before), state: { before: androidStateMeta(before, 't0'), ...(after ? { after: androidStateMeta(after, 't1') } : {}) } };
  return withLabState(m, aw(wb), after ? aw({ tag: 'after', ...wa }) : undefined);
};

test('android profile: model, OS, cores, RAM, max freq per cluster, charge protection', () => {
  const p = androidProfileMeta(probes());
  assert.equal(valueOf(p.model), 'SM-S908E');
  assert.equal(valueOf(p.os), 'Android 15');
  assert.equal(valueOf(p.cpuCores), 5);
  assert.ok('unavailable' in p.ramMb, 'RAM comes from the app now');
  assert.deepEqual(valueOf(p.cpuMaxFreq), [{ cpus: 'cpu0-1', maxKhz: 1785600 }, { cpus: 'cpu4-5', maxKhz: 2496000 }, { cpus: 'cpu7', maxKhz: 2995200 }]);
  assert.equal(valueOf(p.chargeProtection), 'on');
});

test('android state over adb: thermal status, temperatures, caps; the rest waits for the app', () => {
  const s = androidStateMeta(probes({ status: 1, skin: 38.4 }), 'x');
  assert.equal(valueOf(s.thermalStatus), 1);
  assert.equal(valueOf(s.skinC), 38.4);
  assert.equal(valueOf(s.batteryC), 31.5);
  assert.equal(valueOf(s.apC), 44.2);
  assert.ok('unavailable' in s.batteryLevel && 'unavailable' in s.charging && 'unavailable' in s.lowPower);
  assert.deepEqual(valueOf(s.cpuCaps)?.[1], { cpus: 'cpu4-5', maxKhz: 2496000, capKhz: 1651200 });
});

test('android: the app\'s snapshot overlays battery, saver, brightness, memory, network and RAM on the adb state', () => {
  const m = meta(probes({ status: 1, skin: 38.4 }), probes({ status: 1, skin: 39 }), { lowPower: true, thermal: 2, network: 'cellular' }, { thermal: 3, reduceMotion: true });
  const b = m.state!.before;
  assert.equal(valueOf(b.thermalStatus), 2, 'the app wins over dumpsys');
  assert.equal(valueOf(b.skinC), 38.4, 'temperatures stay adb');
  assert.equal(valueOf(b.lowPower), 'on');
  assert.equal(valueOf(b.batteryLevel), 80);
  assert.equal(valueOf(b.charging), 'unplugged');
  assert.equal(valueOf(b.brightness), 50);
  assert.equal(valueOf(b.availableMemoryMb), 3000);
  assert.equal(valueOf(b.network), 'cellular');
  assert.equal(b.screenAwake, undefined, 'screen awake is an environment option on Android, not a reading');
  assert.equal(valueOf(m.state!.after!.thermalStatus), 3);
  assert.equal(valueOf(m.state!.after!.skinC), 39);
  assert.equal(valueOf(m.state!.after!.reduceMotion), 'on');
  assert.equal(valueOf(m.profile.ramMb), 11204);
  assert.equal(valueOf(m.profile.maxFps), 120);
  assert.equal(valueOf(m.profile.model), 'SM-S908E');
  // an app without thermal API (API < 29) leaves dumpsys' status in place
  const old = meta(probes({ status: 1 }), undefined, { thermal: undefined });
  assert.equal(valueOf(old.state!.before.thermalStatus), 1);
});

test('failed or missing probes become unavailable readings, never throw', () => {
  const bad: Probes = { model: { ok: false, error: 'device offline' }, thermal: ok('garbage'), protect_battery: ok('null\n') };
  const p = androidProfileMeta(bad);
  assert.deepEqual(p.model, { unavailable: 'device offline' });
  assert.match((p.cpuCores as { unavailable: string }).unavailable, /cpu.*not run/);
  assert.match((p.chargeProtection as { unavailable: string }).unavailable, /protect_battery/);
  const s = androidStateMeta(bad, 'x');
  assert.match((s.thermalStatus as { unavailable: string }).unavailable, /Thermal Status/);
  assert.ok('unavailable' in s.skinC && 'unavailable' in s.cpuCaps);
});

test('ios profile: model, OS, cores; rest unavailable', () => {
  const details = JSON.stringify({ result: { properties: { hardware: { marketingName: 'iPhone 15', productType: 'iPhone15,4', cpuCount: { logicalCores: 6 } }, software: { osVersionNumber: '18.1' }, state: { name: 'Test iPhone' } } } });
  const p = iosProfileMeta({ details: ok(details) });
  assert.equal(valueOf(p.model), 'iPhone 15');
  assert.equal(valueOf(p.os), 'iOS 18.1');
  assert.equal(valueOf(p.cpuCores), 6);
  assert.ok('unavailable' in p.ramMb && 'unavailable' in p.cpuMaxFreq && 'unavailable' in p.chargeProtection);
  const m: DeviceMeta = { profile: p, stateUnavailable: 'deferred' };
  assert.equal(deviceLine(m), 'iPhone 15 · iOS 18.1 · 6 cores · state not read');
  assert.deepEqual(reportWarnings(m), []);
});

test('deviceLine: saver, thermal, skin before→after, cpu cap', () => {
  assert.equal(deviceLine(meta(probes(), probes({ status: 1, skin: 38.4 }), { lowPower: true }, { thermal: 1 })), 'SM-S908E · Android 15 · saver on→off · thermal 0→1 · skin 36.1→38.4 °C · cpu cap cpu4-5 66%, cpu7 72%');
  assert.equal(deviceLine(meta(probes({ cpu: CPU_FREE }), probes({ cpu: CPU_FREE }))), 'SM-S908E · Android 15 · saver off · thermal 0→0 · skin 36.1→36.1 °C · no cpu cap');
  assert.equal(deviceLine(undefined), undefined);
});

test('reportWarnings: thermal, saver, cap change; a steady cap or clean device has none', () => {
  assert.deepEqual(reportWarnings(meta(probes({ cpu: CPU_FREE }), probes({ cpu: CPU_FREE }))), []);
  assert.deepEqual(reportWarnings(meta(probes(), probes())), []); // capped before and after alike: the device's normal state
  const w = reportWarnings(meta(probes({ cpu: CPU_FREE }), probes({ status: 2 }), { lowPower: true }, { thermal: 2 }));
  assert.equal(w.length, 3);
  assert.match(w[0], /thermal status 0→2 \(moderate\)/);
  assert.match(w[1], /battery saver/);
  assert.match(w[2], /caps changed during the run: none → cpu4-5 66%, cpu7 72%/);
});

const rep = (title: string, m?: DeviceMeta) => ({ title, deviceMeta: m });
test('compareWarnings: device, saver, thermal and caps differences name the tests', () => {
  const a = meta(probes({ cpu: CPU_FREE }), probes({ cpu: CPU_FREE }));
  const b = meta(probes({ cpu: CPU_FREE }), probes({ status: 1, cpu: CPU_CAPPED }), { lowPower: true }, { thermal: 1 });
  const w = compareWarnings([rep('a', a), rep('b', b)]);
  assert.equal(w.length, 3);
  assert.match(w.join('\n'), /battery saver: off \(a\) vs on \(b\)/);
  assert.match(w.join('\n'), /thermal status: 0 \(a\) vs 1 \(b\)/);
  assert.match(w.join('\n'), /CPU caps: none \(a\) vs cpu4-5:66,cpu7:72 \(b\)/);
  const other = { ...a, profile: { ...a.profile, model: { value: 'Pixel 8' } } };
  assert.match(compareWarnings([rep('a', a), rep('p', other)])[0], /device: SM-S908E Android 15 \(a\) vs Pixel 8 Android 15 \(p\)/);
  assert.deepEqual(compareWarnings([rep('a', a), rep('a2', a)]), []);
  assert.deepEqual(compareWarnings([rep('a', a), rep('old')]), []);
});

test('environmentRecord keeps requested options, statuses and the resolved enforce', () => {
  const cfg = { lowPower: 'off', screen: 'awake' } as const;
  const e = environmentRecord(cfg, 'fail', planEnvironment(cfg, 'android-device'), [
    { option: 'lowPower', status: 'applied', before: 'on', after: 'off' },
    { option: 'screen', status: 'failed', before: 'x', error: 'did not take' },
  ], { target: 'android-device' });
  assert.equal(e.enforce, 'fail');
  assert.deepEqual(e.options.map((o) => [o.option, o.outcome]), [['lowPower', 'set'], ['screen', 'set failed'], ['install', 'skipped']]); // install clear-data (Android default) with no result: never silently missing
  assert.equal(e.options[1].error, 'did not take');
});

// ---- probe layer with a fake runner

const outputs: Record<string, string> = {
  model: 'SM-S908E\n', release: '15\n', meminfo: 'MemTotal: 1024 kB\n', protect_battery: '1\n', cpu: CPU_CAPPED, thermal: thermal(0, 35), low_power: '0\n',
  battery: 'status: 3\nlevel: 70\n',
};
const fakeRun = (fail: string[] = []) => async (_c: string, args: string[]) => {
  const cmd = args[args.length - 1];
  const key = Object.entries(ANDROID_PROBES).find(([, v]) => v === cmd)?.[0] ?? '';
  if (fail.includes(key)) throw new Error('boom');
  return outputs[key] ?? '';
};

test('readDeviceStart/End: android reads, partial failure, other platforms', async () => {
  const s = await readDeviceStart({ platform: 'android', id: 'S' }, undefined, fakeRun(['thermal']));
  assert.equal(valueOf(s.profile.model), 'SM-S908E');
  assert.ok('unavailable' in s.state!.before.thermalStatus);
  assert.ok('unavailable' in s.state!.before.lowPower, 'battery and saver are no longer probed over adb');
  const ran: string[] = [];
  const inner = fakeRun();
  await readDeviceStart({ platform: 'android', id: 'S' }, undefined, async (c, args) => { ran.push(args[args.length - 1]); return inner(c, args); });
  for (const key of ['battery', 'low_power', 'meminfo']) assert.ok(!ran.includes(ANDROID_PROBES[key]), `${key} is read in the app now`);
  assert.ok(ran.includes(ANDROID_PROBES.thermal) && ran.includes(ANDROID_PROBES.cpu));
  const e = await readDeviceEnd({ platform: 'android', id: 'S' }, fakeRun());
  assert.equal(valueOf(e?.thermalStatus), 0);
  assert.equal(await readDeviceEnd({ platform: 'ios', id: 'x' }), undefined);
  const sim = await readDeviceStart({ platform: 'ios', kind: 'simulator', id: 'booted' }, 'iPhone 17');
  assert.equal(valueOf(sim.profile.model), 'iPhone 17');
  assert.match(sim.stateUnavailable ?? '', /simulator/);
  const none = await readDeviceStart(undefined);
  assert.match(none.stateUnavailable ?? '', /no device/);
});

// ---- rendering

const phase = { pass: true, ms: 5, steps: [] };
const base = (title: string, deviceMeta?: DeviceMeta) =>
  ({ title, startedAt: 'now', durationMs: 1000, status: 'passed', device: 'd', build: 'release', metricSources: [], iterations: { warmup: 0, measured: 1 }, setup: { steps: [] }, mocks: [], ...(deviceMeta ? { deviceMeta } : {}),
    measures: [{ name: 'm', iterations: [{ n: 0, phase: 'measured', run: phase, reset: phase, ready: null, mockRequests: 0, mockItemsServed: 0, metrics: { initialDisplay: 1, fullDisplay: 2, cpu: 3, memory: 4 } }], aggregate: {}, budgets: [] }] }) as unknown as PerfReport;

test('CLI, markdown and HTML show the device line and warnings; old reports still render', () => {
  const m = { ...meta(probes(), probes({ status: 1, skin: 38.4 }), { lowPower: true }, { thermal: 1 }), environment: environmentRecord({ lowPower: 'off' }, 'warn', planEnvironment({ lowPower: 'off' }, 'android-device'), [{ option: 'lowPower', status: 'failed', before: 'on', error: 'did not take' }]) };
  const r = base('t1', m);
  const cli = renderCliSummary(r, { color: false });
  assert.match(cli, /conditions: SM-S908E · Android 15 · saver on→off · thermal 0→1 · skin 36\.1→38\.4 °C/);
  assert.match(cli, /⚠ thermal status 0→1/);
  assert.match(renderMarkdown([r]), /conditions: SM-S908E/);
  const html = renderHtml([r, base('t2', meta(probes({ cpu: CPU_FREE }), probes({ cpu: CPU_FREE })))]);
  assert.match(html, /conditions: SM-S908E/);
  assert.match(html, /cpuinfo_max_freq/);
  assert.match(html, /did not take/);
  assert.match(html, /reports differ in/);
  assert.match(renderCompareWarnings([r, base('t2', meta(probes({ cpu: CPU_FREE })))], { color: false }), /^⚠ reports differ/);
  const old = base('old');
  assert.doesNotMatch(renderCliSummary(old, { color: false }), /conditions/);
  assert.doesNotMatch(renderHtml([old]), /class="conditions"/);
  assert.doesNotMatch(renderMarkdown([old]), /conditions/);
});

// ---- iOS state from the lab stream (3.6)
const iosBase: DeviceMeta = { profile: iosProfileMeta({ details: ok(JSON.stringify({ result: { properties: { hardware: { marketingName: 'iPhone 17 Pro Max', cpuCount: { logicalCores: 6 } }, software: { osVersionNumber: { stringValue: '26.5.1' } }, state: { name: 'My iPhone' } } } })) } as Probes), stateUnavailable: 'x' };
const lw = (o: Partial<LabWireState> = {}): LabWireState => ({ id: 1, tag: 'before', tm: 1, thermal: 0, lowPower: false, batteryLevel: 0.8, batteryState: 'unplugged', brightness: 0.4, availMemBytes: 2097152000, physMemBytes: 8589934592, maxFps: 120, network: 'wifi', reduceMotion: false, idleTimerDisabled: true, ...o });

test('withLabState: fills state.before/after in place of stateUnavailable, and RAM / max fps in the profile', () => {
  const m = withLabState(iosBase, lw(), lw({ tag: 'after', thermal: 1 }));
  assert.equal(m.stateUnavailable, undefined);
  assert.equal(valueOf(m.state!.before.thermalStatus), 0);
  assert.equal(valueOf(m.state!.after!.thermalStatus), 1);
  assert.equal(valueOf(m.profile.ramMb), 8192);
  assert.equal(valueOf(m.profile.maxFps), 120);
  assert.equal(valueOf(m.profile.model), 'iPhone 17 Pro Max');
  assert.equal(withLabState(iosBase, undefined, undefined), iosBase, 'no snapshot: unchanged, still says why');
});

test('iOS: deviceLine names the thermal state and shows battery, brightness, memory, network, Reduce Motion and screen', () => {
  const line = deviceLine(withLabState(iosBase, lw(), lw({ thermal: 1, tag: 'after' })))!;
  assert.match(line, /^iPhone 17 Pro Max · iOS 26\.5\.1 · saver off · thermal nominal→fair · battery 80% unplugged · brightness 40% · free mem 2000 MB · net wifi · reduce motion off · screen awake on$/);
  assert.doesNotMatch(line, /skin|cpu cap/);
});

test('iOS: the Android warnings work unchanged: thermal, throttling, Low Power Mode, compare', () => {
  assert.deepEqual(reportWarnings(withLabState(iosBase, lw(), lw({ tag: 'after' }))), []);
  assert.match(reportWarnings(withLabState(iosBase, lw(), lw({ thermal: 2, tag: 'after' })))[0], /thermal status nominal→serious \(serious\): the device was throttling/);
  assert.match(reportWarnings(withLabState(iosBase, lw({ lowPower: true }), lw({ tag: 'after' }))).join(), /battery saver was on/);
  const a = { title: 'a', deviceMeta: withLabState(iosBase, lw(), lw({ tag: 'after' })) };
  const b = { title: 'b', deviceMeta: withLabState(iosBase, lw({ lowPower: true, thermal: 1 }), lw({ tag: 'after', thermal: 1 })) };
  const w = compareWarnings([a, b]).join('\n');
  assert.match(w, /battery saver: off \(a\) vs on \(b\)/);
  assert.match(w, /thermal status: 0 \(a\) vs 1 \(b\)/);
});

test('iOS: thermal changes in an iteration and a cooldown that timed out are warnings, even without a state', () => {
  const m: DeviceMeta = { ...withLabState(iosBase, lw(), lw({ tag: 'after' })), thermal: { worst: 'fair', changes: [{ from: 'nominal', to: 'fair', measure: 'list', iteration: 3, phase: 'measured', during: 'iteration' }] }, cooldown: { timeoutMs: 30000, outcome: 'timed-out', startState: 'fair', endState: 'fair', waitedMs: 30500 } };
  const w = reportWarnings(m).join('\n');
  assert.match(w, /thermal state changed nominal→fair in measure `list` iteration 3 \(measured\)/);
  assert.match(w, /cooldown timed out after 31 s \(30 s allowed\): thermal state was fair when waiting started and fair when measuring began/);
  assert.match(reportWarnings({ ...iosBase, cooldown: m.cooldown }).join(), /cooldown timed out/);
});

test('runDeviceNotes lists state before/after, cooldown, thermal changes and each environment outcome', () => {
  const m: DeviceMeta = { ...withLabState(iosBase, lw(), lw({ tag: 'after', thermal: 1 })), cooldown: { timeoutMs: 120000, outcome: 'cooled', startState: 'fair', endState: 'nominal', waitedMs: 41200 }, thermal: { worst: 'fair', changes: [] }, environment: { requested: { screen: 'awake' }, enforce: 'warn', options: [{ option: 'screen', status: 'applied', before: 'auto-lock', after: 'idle timer disabled' }, { option: 'lowPower', status: 'failed', before: 'on', error: 'Low Power Mode is on' }] } };
  const n = runDeviceNotes(m);
  assert.match(n[0], /^state before: low power off · thermal nominal · battery 80% unplugged/);
  assert.match(n[1], /^state after: .*thermal fair/);
  assert.equal(n[2], 'cooldown (timeout 120 s): thermal fair when waiting started · waited 41.2 s · nominal when measuring began · cooled to nominal');
  assert.equal(n[3], 'thermal: worst fair; no change during the run');
  assert.equal(n[4], 'environment screen: set (auto-lock → idle timer disabled)'); // an entry recorded before 3.7 (status) still reads
  assert.equal(n[5], 'environment lowPower: failed (on) — Low Power Mode is on');
  // Android: the same lines, thermal by Android name, plus the adb-only skin temperature and CPU caps
  const an = runDeviceNotes({ ...meta(probes(), probes({ status: 1 }), {}, { thermal: 1 }), cooldown: { timeoutMs: 1000, outcome: 'cooled', startState: 'light', endState: 'none', waitedMs: 500 }, thermal: { worst: 'light', changes: [] } });
  assert.match(an[0], /^state before: low power off · thermal none · battery 80% unplugged · brightness 50% · free mem 3000 MB · net wifi · reduce motion off · skin 36\.1 °C · cpu cap /);
  assert.doesNotMatch(an[0], /screen awake/);
  assert.match(an[1], /^state after: .*thermal none→light|^state after: .*thermal light/);
  assert.match(an[2], /^cooldown \(timeout 1 s\): thermal light when waiting started .* cooled to nominal$/);
  assert.equal(an[3], 'thermal: worst light; no change during the run');
  assert.match(runDeviceNotes(iosBase)[0], /state not recorded: x/);
});

const iosReport = (dm: DeviceMeta, over: object = {}): PerfReport => ({ title: 'ios list', startedAt: '2026-11-30T00:00:00.000Z', durationMs: 1000, status: 'passed', device: 'iPhone', build: 'release', metricSources: ['perfkit-lab'], platform: 'ios', deviceMeta: dm, iterations: { warmup: 0, measured: 0 }, setup: { steps: [] }, mocks: [], measures: [], ...over }) as PerfReport;

test('iOS state, cooldown, thermal changes and environment outcomes reach report.md, index.html and the history entry', () => {
  const dm: DeviceMeta = { ...withLabState(iosBase, lw(), lw({ tag: 'after', thermal: 1 })), cooldown: { timeoutMs: 120000, outcome: 'cooled', startState: 'fair', endState: 'nominal', waitedMs: 41200 }, thermal: { worst: 'fair', changes: [{ from: 'nominal', to: 'fair', measure: 'm', iteration: 2, phase: 'measured', during: 'iteration' }] }, environment: { requested: { screen: 'awake', cooldown: { timeoutMs: 120000 } }, enforce: 'warn', options: [{ option: 'screen', status: 'applied', before: 'auto-lock', after: 'idle timer disabled' }] } };
  const md = renderMarkdown([iosReport(dm)]);
  for (const re of [/conditions: iPhone 17 Pro Max .*thermal nominal→fair/, /> \*\*warning:\*\* thermal status nominal→fair/, /> \*\*warning:\*\* thermal state changed nominal→fair in measure `m` iteration 2/, /- state before: /, /- state after: /, /- cooldown \(timeout 120 s\).*cooled to nominal/, /- thermal: worst fair; changes: nominal→fair/, /- environment screen: set/]) assert.match(md, re);
  const html = renderHtml([iosReport(dm)]);
  for (const re of [/<th>screen awake<\/th>/, /<th>free memory<\/th>/, /state before: /, /cooldown \(timeout 120 s\)/, /thermal: worst fair/, /environment screen: set/, /max fps/, /\{&quot;screen&quot;:&quot;awake&quot;,&quot;cooldown&quot;:\{&quot;timeoutMs&quot;:120000\}\}/]) assert.match(html, re);
  assert.doesNotMatch(html, /skin °C|AP °C/);
  assert.equal(JSON.parse(JSON.stringify(iosReport(dm))).deviceMeta.cooldown.waitedMs, 41200, 'in the JSON');
});

test('multi-run: each run reports its own cooldown, in the markdown and the html', () => {
  const run = (i: number, waited: number): any => ({ run: i, startedAt: `t${i}`, durationMs: 1, status: 'passed', setup: { steps: [] }, measures: [], deviceMeta: { ...withLabState(iosBase, lw(), lw({ tag: 'after' })), cooldown: { timeoutMs: 120000, outcome: waited ? 'cooled' : 'nominal-at-start', startState: waited ? 'fair' : 'nominal', endState: 'nominal', waitedMs: waited } } });
  const r = iosReport(run(1, 0).deviceMeta, { runs: [run(0, 41200), run(1, 0)], plannedRuns: 2 });
  const md = renderMarkdown([r]);
  assert.match(md, /### Run 1\/2[\s\S]*waited 41\.2 s[\s\S]*### Run 2\/2[\s\S]*waited 0\.0 s .*already nominal, did not wait/);
  const html = renderHtml([r]);
  assert.match(html, /Run 1\/2[\s\S]*waited 41\.2 s[\s\S]*Run 2\/2[\s\S]*waited 0\.0 s/);
});
