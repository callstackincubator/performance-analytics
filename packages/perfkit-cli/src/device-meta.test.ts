import assert from 'node:assert/strict';
import { test } from 'node:test';
import { androidProfileMeta, androidStateMeta, compareWarnings, deviceLine, environmentRecord, iosProfileMeta, reportWarnings, valueOf, type DeviceMeta } from './device-meta.ts';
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
const meta = (before: Probes, after?: Probes): DeviceMeta => ({ profile: androidProfileMeta(before), state: { before: androidStateMeta(before, 't0'), ...(after ? { after: androidStateMeta(after, 't1') } : {}) } });

test('android profile: model, OS, cores, RAM, max freq per cluster, charge protection', () => {
  const p = androidProfileMeta(probes());
  assert.equal(valueOf(p.model), 'SM-S908E');
  assert.equal(valueOf(p.os), 'Android 15');
  assert.equal(valueOf(p.cpuCores), 5);
  assert.equal(valueOf(p.ramMb), 11205);
  assert.deepEqual(valueOf(p.cpuMaxFreq), [{ cpus: 'cpu0-1', maxKhz: 1785600 }, { cpus: 'cpu4-5', maxKhz: 2496000 }, { cpus: 'cpu7', maxKhz: 2995200 }]);
  assert.equal(valueOf(p.chargeProtection), 'on');
});

test('android state: thermal, temperatures, battery, saver, caps', () => {
  const s = androidStateMeta(probes({ status: 1, skin: 38.4, lowPower: '1\n' }), 'x');
  assert.equal(valueOf(s.thermalStatus), 1);
  assert.equal(valueOf(s.skinC), 38.4);
  assert.equal(valueOf(s.batteryC), 31.5);
  assert.equal(valueOf(s.apC), 44.2);
  assert.equal(valueOf(s.batteryLevel), 80);
  assert.equal(valueOf(s.charging), 'not charging, USB');
  assert.equal(valueOf(s.lowPower), 'on');
  assert.deepEqual(valueOf(s.cpuCaps)?.[1], { cpus: 'cpu4-5', maxKhz: 2496000, capKhz: 1651200 });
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
  assert.equal(deviceLine(meta(probes({ lowPower: '1\n' }), probes({ status: 1, skin: 38.4 }))), 'SM-S908E · Android 15 · saver on→off · thermal 0→1 · skin 36.1→38.4 °C · cpu cap cpu4-5 66%, cpu7 72%');
  assert.equal(deviceLine(meta(probes({ cpu: CPU_FREE }), probes({ cpu: CPU_FREE }))), 'SM-S908E · Android 15 · saver off · thermal 0→0 · skin 36.1→36.1 °C · no cpu cap');
  assert.equal(deviceLine(undefined), undefined);
});

test('reportWarnings: thermal, saver, cap change; a steady cap or clean device has none', () => {
  assert.deepEqual(reportWarnings(meta(probes({ cpu: CPU_FREE }), probes({ cpu: CPU_FREE }))), []);
  assert.deepEqual(reportWarnings(meta(probes(), probes())), []); // capped before and after alike: the device's normal state
  const w = reportWarnings(meta(probes({ lowPower: '1\n', cpu: CPU_FREE }), probes({ status: 2 })));
  assert.equal(w.length, 3);
  assert.match(w[0], /thermal status 0→2 \(moderate\)/);
  assert.match(w[1], /battery saver/);
  assert.match(w[2], /caps changed during the run: none → cpu4-5 66%, cpu7 72%/);
});

const rep = (title: string, m?: DeviceMeta) => ({ title, deviceMeta: m });
test('compareWarnings: device, saver, thermal and caps differences name the tests', () => {
  const a = meta(probes({ cpu: CPU_FREE }), probes({ cpu: CPU_FREE }));
  const b = meta(probes({ lowPower: '1\n', cpu: CPU_FREE }), probes({ status: 1, cpu: CPU_CAPPED }));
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
  const e = environmentRecord({ lowPower: 'off', screen: 'awake' }, 'fail', [
    { option: 'lowPower', status: 'applied', before: 'on', after: 'off' },
    { option: 'screen', status: 'failed', before: 'x', error: 'did not take' },
  ]);
  assert.equal(e.enforce, 'fail');
  assert.deepEqual(e.options.map((o) => [o.option, o.status]), [['lowPower', 'applied'], ['screen', 'failed']]);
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
  assert.equal(valueOf(s.state!.before.lowPower), 'off');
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
  ({ title, startedAt: 'now', durationMs: 1000, status: 'passed', device: 'd', build: 'release', fakeMetrics: [], metricSources: [], fpsScope: 'device', fpsAvailable: false, iterations: { warmup: 0, measured: 1 }, setup: { steps: [] }, mocks: [], ...(deviceMeta ? { deviceMeta } : {}),
    measures: [{ name: 'm', iterations: [{ n: 0, phase: 'measured', run: phase, reset: phase, ready: null, mockRequests: 0, mockItemsServed: 0, metrics: { initialDisplay: 1, fullDisplay: 2, cpu: 3, memory: 4, fps: null } }], aggregate: {}, budgets: [] }] }) as unknown as PerfReport;

test('CLI, markdown and HTML show the device line and warnings; old reports still render', () => {
  const m = { ...meta(probes({ lowPower: '1\n' }), probes({ status: 1, skin: 38.4 })), environment: environmentRecord({ lowPower: 'off' }, 'warn', [{ option: 'lowPower', status: 'failed', before: 'on', error: 'did not take' }]) };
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
