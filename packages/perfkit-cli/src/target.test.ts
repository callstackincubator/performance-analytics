import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { execFileSync } from 'node:child_process';
import { adbSerials, androidTargetAbi, emulatorAvdName, targetFromConfig, targetFromSessions } from './target.ts';

const strip = (t: any) => (t ? { platform: t.platform, kind: t.kind, id: t.id } : t);

test('session JSON → target device', () => {
  assert.deepEqual(strip(targetFromSessions([{ name: 'e2e-android-0', device: { platform: 'android', id: 'emulator-5554', kind: 'emulator' } }])), { platform: 'android', kind: 'emulator', id: 'emulator-5554' });
  assert.deepEqual(strip(targetFromSessions([{ name: 'e2e-ios-0', device: { platform: 'ios', udid: 'U1', kind: 'device' } }])), { platform: 'ios', kind: 'device', id: 'U1' });
  assert.equal(targetFromSessions([{ name: 'other', device: {} }]), undefined);
});

test('adbSerials keeps only online devices', () => {
  const exec = (() => 'List of devices attached\nemulator-5554\tdevice\nR58M\toffline\nXYZ\tunauthorized\n\n') as unknown as typeof execFileSync;
  assert.deepEqual(adbSerials(exec), ['emulator-5554']);
});

test('targetFromSessions: agent-device 0.21 shape (device is a string); a phone is told from a simulator by its UDID', () => {
  const phone = { name: 'e2e-ios-0', platform: 'ios', device: "Hur's iPhone", id: '00008150-000A5C3421B8C01C', device_udid: '00008150-000A5C3421B8C01C' };
  assert.deepEqual(strip(targetFromSessions([phone])), { platform: 'ios', kind: 'device', id: '00008150-000A5C3421B8C01C' });
  const sim = { name: 'e2e-ios-0', platform: 'ios', device: 'iPhone 17 Pro', id: '9935576F-A730-4500-9AD5-5844973EB3C7' };
  assert.deepEqual(strip(targetFromSessions([sim])), { platform: 'ios', kind: 'simulator', id: '9935576F-A730-4500-9AD5-5844973EB3C7' });
});

test('androidTargetAbi: ANDROID_SERIAL or the only device; undefined otherwise', () => {
  const calls: string[][] = [];
  const exec = ((_c: string, a: string[]) => {
    calls.push(a);
    if (a[0] === 'devices') return 'List of devices attached\nemulator-5554\tdevice\n';
    return 'x86_64\n';
  }) as never;
  assert.equal(androidTargetAbi({}, exec, ['emulator-5554']), 'x86_64');
  assert.deepEqual(calls.at(-1), ['-s', 'emulator-5554', 'shell', 'getprop', 'ro.product.cpu.abi']);
  assert.equal(androidTargetAbi({ ANDROID_SERIAL: 'R5CT' }, exec, ['a', 'b']), 'x86_64');
  assert.deepEqual(calls.at(-1)?.slice(0, 2), ['-s', 'R5CT']);
  assert.equal(androidTargetAbi({}, exec, []), undefined);
  assert.equal(androidTargetAbi({}, exec, ['a', 'b']), undefined);
  assert.equal(androidTargetAbi({}, (() => '$(rm)') as never, ['a']), undefined);
  assert.equal(androidTargetAbi({}, (() => { throw new Error('adb'); }) as never, ['a']), undefined);
});

test('targetFromConfig: with no e2e session, the configured device is matched against what is connected', async () => {
  const connected = async () => [
    { kind: 'ios-simulator' as const, id: '9935576F-A730-4500-9AD5-5844973EB3C7', name: 'iPhone 17 Pro' },
    { kind: 'ios-device' as const, id: '00008150-000A5C3421B8C01C', name: "Hur's iPhone 17 pro max" },
    { kind: 'android' as const, id: 'emulator-5554', name: 'sdk gphone16k arm64' },
  ];
  const phone = await targetFromConfig('/r', 'ios', connected, { ios: "Hur's iPhone 17 Pro Max" }); // names match case-insensitively
  assert.deepEqual(phone, { platform: 'ios', kind: 'device', id: '00008150-000A5C3421B8C01C', sessionDevice: "Hur's iPhone 17 pro max" });
  assert.equal((await targetFromConfig('/r', 'ios', connected, { ios: 'iPhone 17 Pro' }))?.kind, 'simulator');
  const emu = await targetFromConfig('/r', 'android', connected, { android: 'emulator-5554' }); // an id works too
  assert.equal(emu?.kind, 'emulator');
  assert.equal(emu?.id, 'emulator-5554');
  assert.equal(await targetFromConfig('/r', 'ios', connected, { ios: 'iPhone 99' }), undefined); // not connected
  assert.equal(await targetFromConfig('/r', 'ios', connected, {}), undefined); // not named
  assert.equal(await targetFromConfig('/r', 'web', connected, { ios: 'iPhone 17 Pro' }), undefined);
});

test('targetFromConfig: perf.device beats the configured device', async () => {
  const connected = async () => [
    { id: 'A', name: 'iPhone 17 Pro', kind: 'ios-simulator' },
    { id: 'B', name: 'iPhone SE', kind: 'ios-simulator' },
  ] as never;
  assert.equal((await targetFromConfig('/r', 'ios', connected, { ios: 'iPhone 17 Pro' }, 'iPhone SE'))?.id, 'B');
  assert.equal((await targetFromConfig('/r', 'ios', connected, { ios: 'iPhone 17 Pro' }))?.id, 'A');
  assert.equal((await targetFromConfig('/r', 'ios', connected, {}, 'iPhone SE'))?.id, 'B');
});

test('targetFromConfig: an AVD name finds the running emulator, which adb names by its model', async () => {
  const connected = async () => [
    { kind: 'android' as const, id: 'R5CT83DJM1Z', name: 'SM S908E' },
    { kind: 'android' as const, id: 'emulator-5554', name: 'sdk gphone16k arm64' },
  ];
  const avd = (serial: string) => (serial === 'emulator-5554' ? 'Pixel_10_Pro' : undefined);
  const emu = await targetFromConfig('/r', 'android', connected, {}, 'Pixel_10_Pro', avd);
  assert.equal(emu?.id, 'emulator-5554');
  assert.equal(emu?.kind, 'emulator');
  assert.equal(await targetFromConfig('/r', 'android', connected, {}, 'Pixel_9', avd), undefined);
});

test('emulatorAvdName reads the name line of `adb emu avd name`', () => {
  const exec = (() => 'Pixel_10_Pro\r\nOK\r\n') as never;
  assert.equal(emulatorAvdName('emulator-5554', exec), 'Pixel_10_Pro');
  assert.equal(emulatorAvdName('emulator-5554', (() => { throw new Error('offline'); }) as never), undefined);
});
