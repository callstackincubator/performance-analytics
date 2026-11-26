import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { appInstalled, buildCommandFor, devicesInRun, missingAppMessage } from './app-installed.ts';
import type { ListedDevice } from './device.ts';
import { findDevice } from './device-switch.ts';

const sim = (id: string, booted = false): ListedDevice => ({ platform: 'ios', value: 'iPhone 17 Pro Max', label: 'iPhone 17 Pro Max', kind: 'simulator', booted, id });
const phone: ListedDevice = { platform: 'ios', value: "Hur's iPhone", label: "Hur's iPhone", kind: 'device', booted: true, id: '00008150-000A' };
const emu = (booted: boolean): ListedDevice =>
  booted
    ? { platform: 'android', value: 'emulator-5554', label: 'Pixel 10 Pro (emulator-5554)', name: 'Pixel 10 Pro', kind: 'emulator', booted, id: 'emulator-5554' }
    : { platform: 'android', value: 'Pixel_10_Pro', label: 'Pixel_10_Pro', kind: 'emulator', booted };

/** A simulators dir whose simulator `udid` has apps with these bundle ids (plutil is faked: the metadata file holds the id). */
function simulators(udid: string, ids: string[]): { dir: string; exec: (cmd: string, args: string[]) => string } {
  const dir = mkdtempSync(join(tmpdir(), 'sims-'));
  const apps = join(dir, udid, 'data/Containers/Bundle/Application');
  mkdirSync(apps, { recursive: true });
  ids.forEach((id, i) => {
    mkdirSync(join(apps, `C${i}`));
    writeFileSync(join(apps, `C${i}`, '.com.apple.mobile_container_manager.metadata.plist'), id);
  });
  return { dir, exec: (cmd, args) => (cmd === 'plutil' ? `${readFileSync(args.at(-1)!, 'utf8')}\n` : '') };
}

test('appInstalled: a simulator is read from its data directory, booted or not', () => {
  const { dir, exec } = simulators('AAAA', ['com.other', 'com.barern']);
  assert.equal(appInstalled(sim('AAAA'), 'com.barern', { simulatorsDir: dir, exec }), true);
  assert.equal(appInstalled(sim('AAAA'), 'com.missing', { simulatorsDir: dir, exec }), false);
  assert.equal(appInstalled(sim('BBBB'), 'com.barern', { simulatorsDir: dir, exec }), undefined); // unknown simulator: cannot tell
});

test('appInstalled: Android asks pm on a running device; a shut-down emulator cannot be told', () => {
  const calls: string[][] = [];
  // the filter is a substring match: com.barern.extra must not count as com.barern
  const exec = (cmd: string, args: string[]) => (calls.push([cmd, ...args]), args.includes('com.barern') ? 'package:com.barern.extra\npackage:com.barern\n' : 'package:com.missing.extra\n');
  assert.equal(appInstalled(emu(true), 'com.barern', { exec }), true);
  assert.deepEqual(calls[0], ['adb', '-s', 'emulator-5554', 'shell', 'pm', 'list', 'packages', 'com.barern']);
  assert.equal(appInstalled(emu(true), 'com.missing', { exec }), false);
  assert.equal(appInstalled(emu(false), 'com.barern', { exec }), undefined);
});

test('appInstalled: a failing tool means unknown, not missing', () => {
  const exec = () => {
    throw new Error('adb: device offline');
  };
  assert.equal(appInstalled(emu(true), 'com.barern', { exec }), undefined);
});

test('buildCommandFor: perfkit-cli build --device with that very device', () => {
  assert.equal(buildCommandFor(sim('AAAA'), { customBuild: false }), 'perfkit-cli build ios --device AAAA');
  assert.equal(buildCommandFor(phone, { customBuild: false }), 'perfkit-cli build ios --device 00008150-000A');
  assert.equal(buildCommandFor(emu(true), { customBuild: false }), 'perfkit-cli build android --device emulator-5554');
  assert.equal(buildCommandFor(sim('AAAA'), { customBuild: true }), 'perfkit-cli build ios');
});

test('missingAppMessage names the app, the device and the command', () => {
  const m = missingAppMessage([{ device: sim('AAAA'), appId: 'com.barern' }], { customBuild: () => false });
  assert.match(m, /com\.barern is not installed on iPhone 17 Pro Max \(simulator, AAAA\)/);
  assert.match(m, /perfkit-cli build ios --device AAAA/);
});

test('devicesInRun: perf.device groups use their device, the config group uses the configured device per platform', () => {
  const list = [sim('AAAA', true), emu(true)];
  const used = devicesInRun(list, [{ device: 'AAAA' }, {}], { android: 'Pixel_10_Pro', ios: 'iPhone 99' }, findDevice);
  assert.deepEqual(used.map((d) => d.id), ['AAAA', 'emulator-5554']); // iPhone 99 is not listed: left out
  assert.deepEqual(devicesInRun(list, [{ device: 'AAAA' }], { android: 'Pixel_10_Pro' }, findDevice).map((d) => d.id), ['AAAA']);
});
