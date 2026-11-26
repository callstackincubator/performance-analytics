import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deviceMatches, deviceMismatchMessage } from './device.ts';

test('deviceMatches is exact: iPhone 17 does not match Pro/e variants', () => {
  assert.ok(deviceMatches('iPhone 17', 'iPhone 17'));
  assert.ok(deviceMatches(' iphone  17 ', 'iPhone 17'));
  assert.ok(!deviceMatches('iPhone 17', 'iPhone 17 Pro'));
  assert.ok(!deviceMatches('iPhone 17', 'iPhone 17e'));
  assert.ok(!deviceMatches('iPhone 17 Pro', 'iPhone 17'));
});

test('deviceMatches: an AVD name matches the booted emulator name (`_` counts as a space)', () => {
  assert.ok(deviceMatches('Pixel_10_Pro', 'Pixel 10 Pro'));
  assert.ok(!deviceMatches('Pixel_10_Pro', 'Pixel 10'));
});

test('mismatch message names both devices', () => {
  const m = deviceMismatchMessage('iPhone 17', 'iPhone 17 Pro');
  assert.match(m, /'iPhone 17'/);
  assert.match(m, /'iPhone 17 Pro'/);
});

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkDevice, enforceDevice, parseAdbNames, resolveExpectedDevice } from './device.ts';
import { configuredDevices, setDevice } from './e2e-config.ts';
import { parseSessionDeviceNames } from './device.ts';

test('an e2e target device is enforced: a match passes, a different device fails and points at e2e.config.ts', () => {
  const device = 'iPhone 17 Pro';
  assert.equal(checkDevice(device, ['iPhone 17 Pro']), 'iPhone 17 Pro');
  assert.equal(checkDevice(device, ['iPad Air', 'iphone  17 pro']), 'iphone  17 pro'); // any session device may match
  assert.throws(() => checkDevice(device, ['iPhone 17']), (e: Error) => /declares device 'iPhone 17 Pro'/.test(e.message) && /runs on 'iPhone 17'/.test(e.message) && /e2e\.config\.ts/.test(e.message));
  assert.throws(() => checkDevice(device, []), /could not be determined/);
});

const CONFIG = `export default {
  targets: [
    { name: "ios", engine: mobile({ platform: "ios", device: "iPhone 17 Pro" }), app: { bundleId: "a" } },
    { name: "android", engine: mobile({ platform: "android" }), app: { bundleId: "a" } },
  ],
};
`;

test('enforceDevice reads the target device from e2e.config.ts; no device there means nothing to enforce', () => {
  const root = mkdtempSync(join(tmpdir(), 'perf-device-'));
  try {
    writeFileSync(join(root, 'e2e.config.ts'), CONFIG);
    assert.equal(enforceDevice(root, 'android'), undefined);
    assert.equal(enforceDevice(root, undefined), undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('configuredDevices / setDevice: literal devices per platform, inserted only where unset, in the file\'s style', () => {
  assert.deepEqual(configuredDevices(CONFIG), { ios: 'iPhone 17 Pro' });
  assert.equal(setDevice(CONFIG, 'ios', 'iPhone 16'), undefined); // already set: left alone
  const next = setDevice(CONFIG, 'android', 'emulator-5554')!;
  assert.match(next, /mobile\(\{ platform: "android", device: "emulator-5554" \}\)/);
  assert.deepEqual(configuredDevices(next), { ios: 'iPhone 17 Pro', android: 'emulator-5554' });
  assert.equal(setDevice(next, 'android', 'x'), undefined); // idempotent
  const multi = `export default { targets: [{ engine: mobile({\n    platform: 'ios',\n    foo: 1,\n  }) }] };\n`;
  assert.match(setDevice(multi, 'ios', "Max's iPhone")!, /platform: 'ios',\n    device: 'Max\\'s iPhone',\n    foo: 1,/);
  assert.equal(setDevice(`mobile({ platform: "ios", device: process.env.D })`, 'ios', 'x'), undefined); // an expression counts as set
  assert.equal(setDevice(`mobile({ platform: "ios", device })`, 'ios', 'x'), undefined);
  assert.equal(setDevice('export default {};', 'ios', 'x'), undefined);
});

test('rank: one entry per device (booted wins), booted first, then phones, then shut down', async () => {
  const { rank } = await import('./device.ts');
  const d = (value: string, kind: 'simulator' | 'device', booted: boolean) => ({ platform: 'ios' as const, value, label: value, kind, booted });
  const r = rank([d('iPhone 16', 'simulator', false), d('My iPhone', 'device', true), d('iPhone 17 Pro', 'simulator', false), d('iPhone 17 Pro', 'simulator', true)]);
  assert.deepEqual(r.map((x) => [x.value, x.booted]), [['iPhone 17 Pro', true], ['My iPhone', true], ['iPhone 16', false]]);
});

test('parseAdbNames gives the model name and the serial of each connected device', () => {
  const out = 'List of devices attached\nemulator-5554 device product:x model:Pixel_10_Pro device:y transport_id:1\nZZZ offline\n';
  assert.deepEqual(parseAdbNames(out), ['Pixel 10 Pro', 'emulator-5554']);
});

test('configuredDevices: a device name with an escaped quote (Hur\'s iPhone) is read unescaped', () => {
  const text = `export default { targets: [{ engine: mobile({ platform: 'ios', device: 'Hur\\'s iPhone 17 Pro Max' }) }] };`;
  assert.deepEqual(configuredDevices(text), { ios: "Hur's iPhone 17 Pro Max" });
});

test('parseSessionDeviceNames: agent-device 0.21 string device, nested object, and non-e2e sessions', () => {
  const str = JSON.stringify({ data: { sessions: [{ name: 'e2e-ios-0', device: "Hur's iPhone", id: 'UDID1', device_udid: 'UDID1' }, { name: 'other', device: 'x' }] } });
  assert.deepEqual(parseSessionDeviceNames(str), ["Hur's iPhone", 'UDID1', 'UDID1']);
  const obj = JSON.stringify({ data: { sessions: [{ name: 'e2e-android-0', device: { name: 'SM S908E', id: 'R5' } }] } });
  assert.deepEqual(parseSessionDeviceNames(obj), ['SM S908E', 'R5']);
});

test('configuredDevices: `process.env.VAR ?? literal` reads the env value when set, else the literal', () => {
  const text = `export default { targets: [{ engine: mobile({ platform: 'ios', device: process.env.PERFKIT_TEST_DEVICE ?? 'iPhone 17 Pro' }) }] };\n`;
  delete process.env.PERFKIT_TEST_DEVICE;
  assert.deepEqual(configuredDevices(text), { ios: 'iPhone 17 Pro' });
  process.env.PERFKIT_TEST_DEVICE = 'My iPhone';
  try {
    assert.deepEqual(configuredDevices(text), { ios: 'My iPhone' });
  } finally {
    delete process.env.PERFKIT_TEST_DEVICE;
  }
  assert.equal(setDevice(text, 'ios', 'x'), undefined); // has a device key: left alone
});

test('resolveExpectedDevice: test override > config > nothing; blank values count as unset', () => {
  assert.deepEqual(resolveExpectedDevice('iPhone SE', 'iPhone 17 Pro'), { name: 'iPhone SE', source: 'test' });
  assert.deepEqual(resolveExpectedDevice(undefined, 'iPhone 17 Pro'), { name: 'iPhone 17 Pro', source: 'config' });
  assert.deepEqual(resolveExpectedDevice('  ', ' iPhone 17 Pro '), { name: 'iPhone 17 Pro', source: 'config' });
  assert.equal(resolveExpectedDevice(undefined, undefined), undefined);
});

test('the test override is what gets checked, and its failure names perf.device', () => {
  assert.equal(checkDevice('iPhone SE', ['iPhone SE'], 'test'), 'iPhone SE');
  assert.throws(() => checkDevice('iPhone SE', ['iPhone 17 Pro'], 'test'), (e: Error) => /perf\.device/.test(e.message) && !/e2e\.config\.ts\)/.test(e.message) && /runs on 'iPhone 17 Pro'/.test(e.message));
  assert.throws(() => checkDevice('iPhone SE', [], 'test'), /this test declares 'iPhone SE'/);
});

test('enforceDevice: a test override is enforced even when the config names no device', () => {
  const root = mkdtempSync(join(tmpdir(), 'perf-dev-'));
  try {
    writeFileSync(join(root, 'e2e.config.ts'), CONFIG);
    // android has no configured device: without an override nothing is enforced; with one it is (no device detected here -> cannot be determined)
    assert.equal(enforceDevice(root, 'android'), undefined);
    assert.throws(() => enforceDevice(root, 'android', 'Pixel 9'), /Pixel 9/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
