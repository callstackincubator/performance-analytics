import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { takeDeviceFlag } from './args.ts';
import type { ListedDevice } from './device.ts';
import { decideRunDevice, installFailureMessage, keepBuild, keptDir, prepareRunDevice, type RunDevice } from './kept-build.ts';
import { readManifest, writeBuildRecord, writeManifest, type BuildRecord } from './manifest.ts';

const roots: string[] = [];
after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));
const project = () => {
  const r = mkdtempSync(join(tmpdir(), 'perf-kept-'));
  roots.push(r);
  return r;
};

const sim: RunDevice = { platform: 'ios', kind: 'simulator', id: 'UDID-B', name: 'iPhone 17' };
const phone: RunDevice = { platform: 'ios', kind: 'device', id: 'PHONE-1', name: 'My iPhone' };
const droid: RunDevice = { platform: 'android', kind: 'emulator', id: 'emulator-5554', name: 'Pixel_9' };
const rec = (o: Partial<BuildRecord> = {}): BuildRecord => ({ id: 'b1', builtAt: '2026-01-01T00:00:00.000Z', appId: 'com.x', deviceKind: 'simulator', tests: [{ id: 't', mocksHash: 'h' }], filters: [], kept: ['.perf/build/ios/com.x.app'], installedOn: ['UDID-A'], ...o });
const base = (o: object = {}) => ({ device: sim, record: rec(), installed: true as boolean | undefined, keptExists: true, buildCommand: 'perfkit-cli build ios --device UDID-B', ...o });

test('--device: value forms, alias, missing value, and the rest is untouched', () => {
  assert.deepEqual(takeDeviceFlag(['--target', 'ios', '--device', 'iPhone 17', 'a.perf.ts']), { device: 'iPhone 17', args: ['--target', 'ios', 'a.perf.ts'] });
  assert.deepEqual(takeDeviceFlag(['--device=emulator-5554']), { device: 'emulator-5554', args: [] });
  assert.deepEqual(takeDeviceFlag(['--udid', 'X']), { device: 'X', args: [] });
  assert.deepEqual(takeDeviceFlag(['--target', 'ios']), { args: ['--target', 'ios'] });
  assert.deepEqual(takeDeviceFlag(['--', '--device', 'x']), { args: ['--', '--device', 'x'] });
  assert.match(takeDeviceFlag(['--device']) as string, /needs the device to run on/);
  assert.match(takeDeviceFlag(['--device', '--runs', '2']) as string, /needs the device/);
});

test('precedence: the flag names the device, so the config device is not consulted (one group, the flag, all files)', async () => {
  // cli.ts hands runByDevice a single group {device: <flag>, files: every selected file}; verify that contract through runByDevice itself
  const { runByDevice } = await import('./device-switch.ts');
  const cfg = "export default { targets: [{ name: 'ios', use: mobile({ platform: 'ios', device: 'Config Phone', app: { bundleId: 'com.x' } }) }] };\n";
  const written: string[] = [];
  const argvs: string[][] = [];
  const list: ListedDevice[] = [{ platform: 'ios', value: 'iPhone 17', label: 'iPhone 17', kind: 'simulator', booted: true, id: 'UDID-B' }];
  await runByDevice([{ device: 'UDID-B', files: ['a.perf.ts', 'b.perf.ts'] }], {
    root: '/p', args: ['--target', 'ios'], configPath: '/p/e2e.config.ts', readConfig: () => cfg, writeConfig: (_, t) => written.push(t), removeConfig: () => {},
    listDevices: async () => list, runE2e: (a) => (argvs.push(a), 0), stop: () => {},
  });
  assert.equal(argvs.length, 1);
  assert.ok(argvs[0].includes('performance/a.perf.ts') && argvs[0].includes('performance/b.perf.ts'));
  assert.match(written[0], /device: 'UDID-B'/);
  assert.doesNotMatch(written[0], /Config Phone/);
});

test('decide: no build record → error naming the build command', () => {
  const p = decideRunDevice(base({ record: undefined }));
  assert.equal(p.action, 'error');
  assert.match((p as { message: string }).message, /no perf build of the ios app/);
  assert.match((p as { message: string }).message, /\n {2}perfkit-cli build ios --device UDID-B$/);
});

test('decide: contracts changed → "rebuild: contracts changed", even when the app is installed', () => {
  const p = decideRunDevice(base({ installed: true, record: rec({ installedOn: ['UDID-B'] }), contractsProblem: '1 selected test has no up-to-date mocks' }));
  assert.equal(p.action, 'error');
  assert.match((p as { message: string }).message, /rebuild: contracts changed since the build of 2026-01-01/);
  assert.match((p as { message: string }).message, /perfkit-cli build ios --device UDID-B/);
});

test('decide: the device has this build → run, no install', () => {
  assert.deepEqual(decideRunDevice(base({ record: rec({ installedOn: ['UDID-B'] }) })), { action: 'run' });
  // could not tell whether the app is there (emulator down, tool failed): trust the record
  assert.deepEqual(decideRunDevice(base({ record: rec({ installedOn: ['UDID-B'] }), installed: undefined })), { action: 'run' });
});

test('decide: app missing → install the kept copy; another build there → install, as stale', () => {
  assert.deepEqual(decideRunDevice(base({ installed: false })), { action: 'install', why: 'missing' });
  assert.deepEqual(decideRunDevice(base({ installed: false, record: rec({ installedOn: ['UDID-B'] }) })), { action: 'install', why: 'missing' }); // recorded, but uninstalled since
  assert.deepEqual(decideRunDevice(base({ installed: true })), { action: 'install', why: 'stale' });
});

test('decide: no kept copy → error with the reason and the exact command', () => {
  const none = decideRunDevice(base({ record: rec({ kept: undefined, keptError: 'could not find the build in DerivedData' }) }));
  assert.equal(none.action, 'error');
  assert.match((none as { message: string }).message, /no copy of the ios build was kept \(could not find the build in DerivedData\)/);
  assert.match((none as { message: string }).message, /perfkit-cli build ios --device UDID-B/);
  const gone = decideRunDevice(base({ keptExists: false }));
  assert.equal(gone.action, 'error');
});

test('decide: an iOS simulator build is refused for a phone and the other way round', () => {
  const toPhone = decideRunDevice(base({ device: phone, buildCommand: 'perfkit-cli build ios --device PHONE-1' }));
  assert.equal(toPhone.action, 'error');
  assert.match((toPhone as { message: string }).message, /kept build is for a simulator and My iPhone .* is a phone/);
  const toSim = decideRunDevice(base({ record: rec({ deviceKind: 'device' }) }));
  assert.match((toSim as { message: string }).message, /kept build is for a phone and iPhone 17 .* is a simulator/);
  // Android: the same apk goes to emulators and phones alike
  assert.deepEqual(decideRunDevice(base({ device: droid, record: rec({ deviceKind: 'device', kept: ['x.apk'] }), installed: false })), { action: 'install', why: 'missing' });
});

test('install failure on a phone says "rebuild for this phone"; an ABI mismatch says rebuild; others keep the installer text', () => {
  const m = installFailureMessage(phone, 'perfkit-cli build ios --device PHONE-1', 'installing the app failed: xcrun devicectl ...\nerror: A valid provisioning profile for this executable was not found');
  assert.match(m, /rebuild for this phone/);
  assert.match(m, /perfkit-cli build ios --device PHONE-1/);
  assert.match(m, /provisioning profile/);
  assert.match(installFailureMessage(droid, 'perfkit-cli build android --device emulator-5554', 'Failure [INSTALL_FAILED_NO_MATCHING_ABIS]'), /does not fit this device.*rebuild for it/s);
  assert.match(installFailureMessage(sim, 'perfkit-cli build ios --device UDID-B', 'boom'), /installing the kept build failed[\s\S]*boom/);
});

const listed = (d: RunDevice): ListedDevice => ({ platform: d.platform, kind: d.kind, value: d.name, label: d.name, booted: true, id: d.id });

test('prepare: installs the kept copy, says so, and records the device', () => {
  const root = project();
  writeManifest(root, [{ id: 't', mocksHash: 'h' }]);
  writeBuildRecord(root, 'ios', rec());
  const logs: string[] = [];
  const installed: string[][] = [];
  const msg = prepareRunDevice({ device: sim, listed: listed(sim), record: rec(), customBuild: false }, {
    root, appInstalled: () => false, artifactExists: () => true, install: (d, appId, art) => void installed.push([d.id, appId, ...art.paths]), log: (m) => logs.push(m),
  });
  assert.equal(msg, undefined);
  assert.deepEqual(installed, [['UDID-B', 'com.x', join(root, '.perf/build/ios/com.x.app')]]);
  assert.match(logs[0], /com\.x is not installed on iPhone 17; installing the kept ios build .* without rebuilding/);
  assert.match(logs[1], /installed on iPhone 17/);
  assert.deepEqual(readManifest(root)?.builds?.ios?.installedOn, ['UDID-A', 'UDID-B']);
});

test('prepare: already installed → no install call; install failure on a phone → the rebuild message', () => {
  const root = project();
  const logs: string[] = [];
  let calls = 0;
  const deps = { root, artifactExists: () => true, install: () => void calls++, log: (m: string) => logs.push(m) };
  assert.equal(prepareRunDevice({ device: sim, listed: listed(sim), record: rec({ installedOn: ['UDID-B'] }), customBuild: false }, { ...deps, appInstalled: () => true }), undefined);
  assert.equal(calls, 0);
  assert.match(logs[0], /already has the perf build.*running without installing/);
  const msg = prepareRunDevice({ device: phone, listed: listed(phone), record: rec({ deviceKind: 'device' }), customBuild: false }, {
    ...deps, appInstalled: () => false, install: () => { throw new Error('installing the app failed: no provisioning profile'); },
  });
  assert.match(msg!, /rebuild for this phone/);
  assert.match(msg!, /perfkit-cli build ios --device PHONE-1/);
});

test('keepBuild: records the copy and the device; a failed capture is recorded, not thrown; the other platform record survives a rewrite', () => {
  const root = project();
  writeManifest(root, [{ id: 't', mocksHash: 'h' }]);
  const dev = { platform: 'ios' as const, kind: 'simulator' as const, id: 'UDID-A', name: 'A' };
  const ok = keepBuild({ root, platform: 'ios', device: dev, appId: 'com.x', since: 0, tests: [{ id: 't', mocksHash: 'h' }], filters: ['f'] }, {
    capture: (_d, _a, dir) => {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'com.x.app'), '');
      return { platform: 'ios', paths: [join(dir, 'com.x.app')] };
    },
  });
  assert.deepEqual(ok.kept, ['.perf/build/ios/com.x.app']);
  assert.deepEqual(ok.installedOn, ['UDID-A']);
  const bad = keepBuild({ root, platform: 'android', device: { ...dev, platform: 'android', id: 'emu' }, appId: 'com.x', since: 0, tests: [], filters: [] }, {
    capture: () => { throw new Error('com.x is not installed on A\nmore'); },
  });
  assert.equal(bad.kept, undefined);
  assert.equal(bad.keptError, 'com.x is not installed on A');
  assert.ok(!existsSync(keptDir(root, 'android')));
  writeManifest(root, [{ id: 't2', mocksHash: 'h2' }]); // next build starts by rewriting the manifest
  const m = readManifest(root)!;
  assert.equal(m.builds?.ios?.id, ok.id);
  assert.equal(m.builds?.android?.keptError, 'com.x is not installed on A');
});

test('keepBuild without a device: the APK comes from Gradle’s outputs and is installed nowhere, so a run installs it', () => {
  const root = project();
  const record = keepBuild({ root, platform: 'android', device: undefined, appId: 'com.x', since: 0, tests: [], filters: [] }, {
    captureBuilt: (androidDir, appId, dir) => {
      assert.deepEqual([androidDir, appId], [join(root, 'android'), 'com.x']);
      return { platform: 'android', paths: [join(dir, 'app-release.apk')] };
    },
  });
  assert.deepEqual(record.kept, ['.perf/build/android/app-release.apk']);
  assert.deepEqual(record.installedOn, []);
});
