import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseDoctorArgs } from './args.ts';
import { androidProfile, buildRows, iosDeviceProfile, parseBattery, parseCpu, parseIosDetails, parseMeminfo, parseSetting, parseThermal, renderReport, type Probes, type Row } from './doctor.ts';
import { parseAdbDevices, parseDevicectlList, parseSimctlBooted } from './doctor-probe.ts';

const ok = (out: string) => ({ ok: true as const, out });
const THERMAL = `Thermal Status: 0
Cached temperatures:
	Temperature{mValue=35.4, mType=3, mName=SKIN, mStatus=0}
	Temperature{mValue=36.9, mType=1, mName=AP, mStatus=0}
Current temperatures from HAL:
	Temperature{mValue=35.6, mType=3, mName=SKIN, mStatus=0}`;
const ANDROID: Probes = {
  model: ok('SM-S908E\n'),
  release: ok('15\n'),
  wifi_on: ok('1\n'),
  mobile_data: ok('1\n'),
  airplane_mode_on: ok('0\n'),
  low_power: ok('1\n'),
  zen_mode: ok('0\n'),
  stay_on_while_plugged_in: ok('15\n'),
  protect_battery: ok('1\n'),
  power: ok('  mWakefulness=Awake\n  mWakeLockSummary=0x0\n'),
  packages: ok('package:com.a\npackage:com.b\n'),
  meminfo: ok('MemTotal:       11473784 kB\nMemFree:  100 kB\nMemAvailable:    4000000 kB\n'),
  uptime: ok('93784.12 700000.00\n'),
  battery: ok('Current Battery Service state:\n  AC powered: false\n  USB powered: true\n  status: 4\n  level: 80\n  temperature: 301\n'),
  thermal: ok(THERMAL),
  cpu: ok('cpu0 1785600 1363200\ncpu1 1785600 1363200\ncpu4 2496000 1651200\ncpu7 2995200 2169600\n'),
};
const by = (rows: Row[]) => Object.fromEntries(rows.map((r) => [r.option, r]));

test('parsers: setting null, thermal first reading wins, battery, meminfo, cpu clusters', () => {
  assert.equal(parseSetting('null\n'), undefined);
  assert.equal(parseSetting('1\n'), '1');
  assert.throws(() => parseSetting(''), /empty/);
  const t = parseThermal(THERMAL);
  assert.equal(t.status, 0);
  assert.equal(t.temps.SKIN, 35.4);
  assert.deepEqual(parseBattery(String(ANDROID.battery && 'out' in ANDROID.battery ? ANDROID.battery.out : '')), { level: 80, status: 4, usb: true, ac: false });
  assert.deepEqual(parseMeminfo('MemTotal: 5 kB\nMemAvailable: 3 kB'), { totalKb: 5, availableKb: 3 });
  const c = parseCpu('cpu0 1785600 1363200\ncpu1 1785600 1785600\ncpu7 2995200 2995200\njunk');
  assert.deepEqual(c.map((x) => [x.cpus, x.maxKhz, x.capKhz]), [[[0, 1], 1785600, 1363200], [[7], 2995200, 2995200]]);
  assert.throws(() => parseThermal('nothing'), /Thermal Status/);
});

test('android: every option controlled, readings parsed', () => {
  const r = by(buildRows('android', ANDROID));
  for (const row of Object.values(r)) assert.equal(row.status, row.option === 'cooldown' ? 'in-app' : 'controlled', row.option);
  assert.equal(r.network.reading, 'wifi on, mobile data on');
  assert.equal(r.lowPower.reading, 'on');
  assert.equal(r.screenAwake.reading, 'Awake, stay_on_while_plugged_in=15');
  assert.equal(r.doNotDisturb.reading, 'off');
  assert.match(r.otherApps.reading, /^2 third-party apps, 3,906 MB available$/);
  assert.equal(r.reboot.reading, 'up 1d 2h');
  assert.equal(r.cooldown.reading, 'status 0 (none), skin 35.4 °C');
  assert.equal(r.chargeProtection.reading, 'on');
});

test('android charge protection: unavailable without protect_battery', () => {
  const r = by(buildRows('android', { ...ANDROID, protect_battery: ok('null\n') }));
  assert.equal(r.chargeProtection.status, 'unavailable');
  assert.equal(r.network.status, 'controlled');
});

test('android: a failed or unparsable read is unknown with the error, never a throw', () => {
  const r = by(buildRows('android', { ...ANDROID, thermal: { ok: false, error: 'closed' }, battery: ok('garbage'), low_power: ok('') }));
  assert.equal(r.cooldown.status, 'unknown');
  assert.equal(r.cooldown.error, 'closed');
  assert.equal(r.lowPower.status, 'unknown');
  assert.match(r.lowPower.error ?? '', /empty/);
  assert.equal(r.airplane.status, 'controlled');
  const p = androidProfile({ ...ANDROID, battery: ok('garbage') });
  assert.match(p.find((x) => x.label === 'battery')?.error ?? '', /level/);
  // nothing probed at all still yields a full report
  assert.equal(buildRows('android', {}).filter((x) => x.status === 'unknown').length, 10 - 1 /* install has no read */);
  assert.equal(androidProfile({}).length, 9);
});

test('ios simulator: nothing perf.environment declares is applied, so every row is not-applicable (derived from the capability table)', () => {
  const r = buildRows('ios-simulator', {});
  assert.ok(r.every((x) => x.status === 'not-applicable'));
});

test('ios device: matrix from the doc', () => {
  const r = by(buildRows('ios-device', {}));
  assert.deepEqual(['otherApps', 'install', 'reboot'].map((o) => r[o].status), ['controlled', 'controlled', 'controlled']);
  assert.match(r.reboot.note ?? '', /locked, needs a passcode/);
  assert.deepEqual(['doNotDisturb', 'airplane'].map((o) => r[o].status), ['checklist', 'checklist']);
  // 3.6: read back from the app during a run
  assert.deepEqual(['lowPower', 'network'].map((o) => r[o].status), ['checked', 'checked']);
  assert.equal(r.screenAwake.status, 'in-app');
  assert.match(r.screenAwake.note ?? '', /idle timer.*read back/);
  assert.equal(r.cooldown.status, 'in-app');
  assert.deepEqual(['lowPower', 'network', 'screenAwake', 'cooldown'].map((o) => r[o].reading), Array(4).fill('in-app only'));
});

const DETAILS = JSON.stringify({ result: { properties: { hardware: { marketingName: 'iPhone 17 Pro Max', productType: 'iPhone18,2', internalStorageCapacity: 256000000000, cpuCount: { logicalCores: 6 }, cpuType: {} }, software: { osVersionNumber: { stringValue: '26.5.1' }, osBuildVersions: { buildVersion: { name: '23F81' } } }, state: { name: 'My iPhone', developerModeStatus: { enabled: { mode: 1 } } }, connection: { state: 'connected' } }, hardwareProperties: { cpuType: { name: 'arm64e' } } } });

test('ios device profile: details + lockState; bad JSON becomes unknown', () => {
  assert.equal(parseIosDetails(DETAILS).os, '26.5.1');
  assert.equal(parseIosDetails(DETAILS).build, '23F81');
  assert.equal(parseIosDetails(DETAILS).developerMode, 'enabled');
  const p = iosDeviceProfile({ details: ok(DETAILS), lockState: ok(JSON.stringify({ result: { passcodeRequired: true, unlockedSinceBoot: true } })) });
  assert.match(p.find((x) => x.label === 'model')!.value, /iPhone 17 Pro Max \(iPhone18,2\)/);
  assert.match(p.find((x) => x.label === 'lock state')!.value, /passcodeRequired=true/);
  const bad = iosDeviceProfile({ details: ok('not json'), lockState: { ok: false, error: 'locked' } });
  assert.ok(bad.every((x) => x.value === 'unknown' && x.error));
});

test('discovery parsers', () => {
  assert.deepEqual(parseAdbDevices('List of devices attached\nR5CT83DJM1Z device usb:1 product:x model:SM_S908E device:y\nemulator-5554 offline\n'), [{ id: 'R5CT83DJM1Z', name: 'SM S908E' }]);
  assert.deepEqual(parseDevicectlList(JSON.stringify({ result: { devices: [{ properties: { hardware: { udid: 'U1', reality: 'physical' }, state: { name: 'Phone' }, connection: { state: 'connected' } } }, { properties: { hardware: { udid: 'S', reality: 'simulated' } } }] } })), [{ id: 'U1', name: 'Phone', state: 'connected' }]);
  assert.deepEqual(parseSimctlBooted(JSON.stringify({ devices: { 'com.apple.CoreSimulator.SimRuntime.iOS-26-4': [{ name: 'iPhone 17 Pro', state: 'Booted', udid: 'X' }, { name: 'a', state: 'Shutdown', udid: 'Y' }] } })), [{ id: 'X', name: 'iPhone 17 Pro', runtime: 'iOS 26.4' }]);
});

test('render and args', () => {
  const text = renderReport({ id: 'S', name: 'Pixel', kind: 'android', profile: androidProfile(ANDROID), rows: buildRows('android', { ...ANDROID, thermal: { ok: false, error: 'closed' } }) });
  assert.match(text, /cooldown \/ thermal\s+unknown\s+unknown\s+\[error: closed\]/);
  assert.deepEqual(parseDoctorArgs(['--device', 'X', '--json']), { device: 'X', json: true });
  assert.equal(parseDoctorArgs(['--device']), '--device needs a device id');
  assert.deepEqual(parseDoctorArgs(['--platform', 'ios']), { platform: 'ios', json: false });
  assert.deepEqual(parseDoctorArgs(['--platform=android']), { platform: 'android', json: false });
  assert.equal(parseDoctorArgs(['--platform', 'web']), '--platform must be ios or android');
  assert.match(String(parseDoctorArgs(['x'])), /unexpected/);
});

test('lab checks: flag, sdk and sink problems are reported separately', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { labFlagProblem, sinkProblem, labChecks } = await import('./doctor-lab.ts');
  const root = mkdtempSync(join(tmpdir(), 'doctor-lab-'));
  assert.match(labFlagProblem(root)!, /ios\/Pods not found/);
  const tsf = join(root, 'ios/Pods/Target Support Files/MargeloAnalyticsNative');
  mkdirSync(tsf, { recursive: true });
  writeFileSync(join(tsf, 'a.release.xcconfig'), 'SWIFT_ACTIVE_COMPILATION_CONDITIONS = $(inherited)\n');
  assert.match(labFlagProblem(root)!, /without|not built with the lab flag/);
  writeFileSync(join(tsf, 'a.release.xcconfig'), 'OTHER_SWIFT_FLAGS = -DPERFKIT_LAB\nSWIFT_ACTIVE_COMPILATION_CONDITIONS = PERFKIT_LAB\n');
  assert.equal(labFlagProblem(root), undefined);
  assert.match((await sinkProblem(undefined))!, /no network address/);
  assert.equal(await sinkProblem('127.0.0.1'), undefined);
  const checks = await labChecks(root, 'ios-simulator');
  assert.deepEqual(checks.map((c) => c.ok), [false, true, true, false, true]); // sdk not installed and no init call in the temp dir
});

test('android lab checks: the APK flag, the adb reverse and the end-to-end ping are separate checks, and the reverse is removed', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { androidFlagProblem, adbSinkProblem, androidLabChecks, devicePingCommand } = await import('./doctor-lab.ts');
  const { ANDROID_LAB_PORT } = await import('./android-lab.ts');
  const root = mkdtempSync(join(tmpdir(), 'doctor-android-lab-'));
  assert.match(androidFlagProblem(root)!, /no release APK/);
  const out = join(root, 'android/app/build/outputs/apk/release');
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'app-release.apk'), 'x');
  assert.match(androidFlagProblem(root, () => false)!, /no PERFKIT_LAB/);
  assert.equal(androidFlagProblem(root, () => true), undefined);

  // a device whose reverse works and whose nc reaches the sink
  const calls: string[][] = [];
  const good = (args: string[]) => {
    calls.push(args);
    if (args.includes('--list')) return `host-1 tcp:${ANDROID_LAB_PORT} tcp:1234\n`;
    if (args.includes('shell')) return 'HTTP/1.0 200 OK\r\n\r\n{"th":1}';
    return '';
  };
  const goodShell = async (a: string[]) => good(a);
  const ok = await adbSinkProblem('R5CT', undefined, good, goodShell);
  assert.equal(ok.problem, undefined);
  assert.deepEqual(calls[0].slice(0, 4), ['-s', 'R5CT', 'reverse', `tcp:${ANDROID_LAB_PORT}`]);
  assert.deepEqual(calls[calls.length - 1], ['-s', 'R5CT', 'reverse', '--remove', `tcp:${ANDROID_LAB_PORT}`]);
  assert.match(devicePingCommand(), new RegExp(`sleep 2\\) \\| toybox nc -w 5 127.0.0.1 ${ANDROID_LAB_PORT}`));

  // reverse refused: the problem names adb
  const refused = await adbSinkProblem('R5CT', undefined, (a) => { if (a.includes('reverse') && !a.includes('--remove')) throw new Error('error: device unauthorized'); return ''; });
  assert.match(refused.problem!, /adb reverse failed: error: device unauthorized/);
  // reverse listed nowhere
  assert.match((await adbSinkProblem('R5CT', undefined, () => '')).problem!, /did not stick/);
  // reverse fine, no reply from the sink
  assert.match((await adbSinkProblem('R5CT', undefined, (a) => (a.includes('--list') ? `tcp:${ANDROID_LAB_PORT}` : ''), async () => '')).problem!, /no reply from the sink/);
  // no nc on the device: the reverse alone is reported, not a failure
  const noNc = await adbSinkProblem('R5CT', undefined, (a) => (a.includes('--list') ? `tcp:${ANDROID_LAB_PORT}` : ''), async () => { throw new Error('nc: not found'); });
  assert.equal(noNc.problem, undefined);
  assert.match(noNc.detail, /needs `nc`/);

  const checks = await androidLabChecks(root, 'R5CT', { adb: good, shell: goodShell, hasFlag: () => true });
  assert.deepEqual(checks.map((c) => c.label), ['lab: SDK installed', 'lab: flag in build', 'lab: sink + adb reverse', 'lab: SDK init call', 'e2e versions']);
  assert.deepEqual(checks.map((c) => c.ok), [false, true, true, false, true]); // sdk not installed and no init call in the temp dir
});

test('callsAnalyticsInit finds PerformanceAnalytics.init in app sources and skips node_modules', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { callsAnalyticsInit, initCheck } = await import('./doctor-lab.ts');
  const root = mkdtempSync(join(tmpdir(), 'pk-init-'));
  mkdirSync(join(root, 'node_modules', 'x'), { recursive: true });
  writeFileSync(join(root, 'node_modules', 'x', 'i.js'), 'PerformanceAnalytics.init({})');
  assert.equal(callsAnalyticsInit(root), false);
  assert.match(initCheck(root).detail, /PerformanceAnalytics\.init/);
  writeFileSync(join(root, 'index.js'), "import { PerformanceAnalytics } from 'margelo-analytics-sdk';\nPerformanceAnalytics.init({});");
  assert.equal(callsAnalyticsInit(root), true);
  assert.equal(initCheck(root).ok, true);
});
