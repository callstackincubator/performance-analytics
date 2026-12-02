import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeRunDevice, distinctReferences, matchReference, parseDeviceInput, referenceFromRunDevice, referenceStatusLines, runDeviceFromDoctor, type AndroidReference, type DeviceInput, type IosReference, type RunDevice } from './reference-device.ts';
import { renderEnvPlans } from './env-plan.ts';

const pixel8: RunDevice = { platform: 'android', kind: 'device', name: 'Pixel 8', model: 'Pixel 8', id: '37201FDJG00ABC', os: 'Android 15' };
const sim17: RunDevice = { platform: 'ios', kind: 'simulator', name: 'iPhone 17', model: 'iPhone 17', id: 'A1B2C3D4-0000-4000-8000-000000000001', os: 'iOS 26.0' };
const droid = (name: string, kind: AndroidReference['kind'] = 'device', os?: string): AndroidReference => ({ name, kind, ...(os ? { os } : {}) });
const ios = (name: string, kind: IosReference['kind'] = 'simulator', os?: string): IosReference => ({ name, kind, ...(os ? { os } : {}) });

test('same model on the same kind is the reference: enforced', () => {
  const m = matchReference(droid('Pixel 8'), pixel8);
  assert.equal(m.enforced, true);
  assert.equal(m.basis, 'name');
  assert.match(m.message, /budgets enforced/);
});

test('another model: not enforced, message names both devices', () => {
  const m = matchReference(droid('Pixel 8'), { ...pixel8, name: 'Pixel 6', model: 'Pixel 6' });
  assert.equal(m.enforced, false);
  assert.equal(m.message, 'reference device Pixel 8, ran on Pixel 6: budgets not enforced');
});

test('matching ignores case, spacing and AVD underscores', () => {
  assert.equal(matchReference(droid(' pixel  8 '), pixel8).enforced, true);
  const emu: RunDevice = { platform: 'android', kind: 'emulator', name: 'Pixel_10_Pro', id: 'emulator-5554' };
  assert.equal(matchReference(droid('Pixel_10_Pro', 'emulator'), emu).enforced, true);
  assert.equal(matchReference(droid('Pixel_10_Pro', 'emulator'), { ...emu, name: 'Pixel 10' }).enforced, false);
});

test('a name is exact: iPhone 17 is not iPhone 17 Pro', () => {
  assert.equal(matchReference(ios('iPhone 17'), { ...sim17, name: 'iPhone 17 Pro', model: 'iPhone 17 Pro' }).enforced, false);
});

test('the kind must match: simulator numbers are not phone numbers', () => {
  const phone: RunDevice = { platform: 'ios', kind: 'device', name: 'Hur’s iPhone', model: 'iPhone 17', id: '00008150-000A5C3421B8C01C' };
  const m = matchReference(ios('iPhone 17', 'simulator'), phone);
  assert.equal(m.enforced, false);
  assert.equal(m.basis, 'kind');
  assert.equal(m.message, 'reference device iPhone 17 (simulator), ran on Hur’s iPhone (physical device): budgets not enforced (simulator numbers are not physical device numbers)');
  assert.equal(matchReference(ios('iPhone 17', 'device'), phone).enforced, true); // by model
  assert.equal(matchReference(ios('iPhone 17', 'device'), sim17).enforced, false);
});

test('a phone is found by its model although its name is something else', () => {
  const m = matchReference(ios('iPhone 17', 'device'), { platform: 'ios', kind: 'device', name: 'Hur’s iPhone', model: 'iPhone 17' });
  assert.equal(m.enforced, true);
  assert.equal(m.basis, 'model');
});

test('an exact UDID or serial matches that device (kind still has to fit), any case', () => {
  assert.equal(matchReference(ios('a1b2c3d4-0000-4000-8000-000000000001'), sim17).basis, 'id');
  assert.equal(matchReference(ios('a1b2c3d4-0000-4000-8000-000000000001', 'device'), sim17).enforced, false);
  assert.equal(matchReference(droid('37201FDJG00ABC'), pixel8).enforced, true);
  assert.equal(matchReference(droid('37201FDJG00ZZZ'), pixel8).enforced, false);
});

test('same model on another OS: still enforced, with a warning', () => {
  const m = matchReference(ios('iPhone 17', 'simulator', 'iOS 18.2'), sim17);
  assert.equal(m.enforced, true);
  assert.equal(m.warnings.length, 1);
  assert.match(m.warnings[0], /iOS 18\.2.*iOS 26\.0.*still enforced/);
  assert.deepEqual(matchReference(ios('iPhone 17', 'simulator', 'ios 26.0'), sim17).warnings, []);
  assert.deepEqual(matchReference(ios('iPhone 17'), sim17).warnings, []); // no os declared: nothing to compare
});

test('an unknown device (nothing recorded) is not the reference', () => {
  assert.equal(matchReference(droid('Pixel 8'), { platform: 'android', kind: 'device' }).enforced, false);
});

test('referenceFromRunDevice returns exactly the perf.device shape, which matchReference accepts', () => {
  const emu: RunDevice = { platform: 'android', kind: 'emulator', name: 'Pixel_10_Pro', model: 'sdk_gphone64', os: 'Android 16' };
  assert.deepEqual(referenceFromRunDevice(pixel8), { android: { name: 'Pixel 8', kind: 'device', os: 'Android 15' } });
  assert.deepEqual(referenceFromRunDevice(sim17), { ios: { name: 'iPhone 17', kind: 'simulator', os: 'iOS 26.0' } });
  assert.deepEqual(referenceFromRunDevice(emu), { android: { name: 'Pixel_10_Pro', kind: 'emulator', os: 'Android 16' } });
  for (const d of [pixel8, sim17, emu]) {
    const ref = referenceFromRunDevice(d)!;
    assert.deepEqual(parseDeviceInput(ref), ref, describeRunDevice(d)); // valid input as is
    assert.equal(matchReference(ref[d.platform]!, d).enforced, true, describeRunDevice(d));
    assert.deepEqual(matchReference(ref[d.platform]!, d).warnings, []);
  }
  assert.equal(referenceFromRunDevice({ platform: 'ios', kind: 'device' }), undefined);
  assert.equal(referenceFromRunDevice({ platform: 'ios', kind: 'emulator', name: 'x' }), undefined); // kind does not fit the platform
});

test('parseDeviceInput accepts only { ios?, android? } of { name, kind, os? }, trimmed', () => {
  assert.deepEqual(parseDeviceInput({ ios: { name: ' iPhone 17 ', kind: 'simulator', os: ' iOS 26.0 ' }, android: { name: 'Pixel 8', kind: 'device' } }), { ios: { name: 'iPhone 17', kind: 'simulator', os: 'iOS 26.0' }, android: { name: 'Pixel 8', kind: 'device' } });
  assert.deepEqual(parseDeviceInput({ android: { name: 'Pixel_10_Pro', kind: 'emulator' } }), { android: { name: 'Pixel_10_Pro', kind: 'emulator' } });
});

test('parseDeviceInput: old forms throw one migration line, filled in where the name says the platform', () => {
  const msg = (v: unknown) => { try { parseDeviceInput(v); } catch (e) { return (e as Error).message; } return ''; };
  assert.equal(msg('iPhone 17 Pro'), "perf.device('iPhone 17 Pro') is no longer supported: use perf.device({ ios: { name: 'iPhone 17 Pro', kind: 'simulator' } })");
  assert.equal(msg('Pixel 8'), "perf.device('Pixel 8') is no longer supported: use perf.device({ android: { name: 'Pixel 8', kind: 'emulator' | 'device' } })");
  assert.equal(msg('Some Phone'), "perf.device('Some Phone') is no longer supported: use perf.device({ <ios|android>: { name: 'Some Phone', kind: 'simulator' | 'emulator' | 'device' } })");
  assert.equal(msg({ name: 'Pixel 8', kind: 'device' }), "perf.device({ name: 'Pixel 8', kind: 'device' }) is no longer supported: use perf.device({ android: { name: 'Pixel 8', kind: 'device' } })");
  assert.equal(msg({ ios: 'iPhone 16' }), "perf.device({ ios: 'iPhone 16' }) is no longer supported: use perf.device({ ios: { name: 'iPhone 16', kind: 'simulator' } })");
  assert.match(msg({ ios: 'iPhone 16', android: { name: 'Pixel 8', kind: 'device' } }), /perf\.device\(\{ ios: 'iPhone 16' \}\) is no longer supported/);
  for (const bad of [undefined, null, 42, [], {}]) assert.match(msg(bad), /perf\.device/, JSON.stringify(bad));
  assert.ok(msg(42) && msg({}));
});

test('parseDeviceInput: kind is required and must fit the platform; bad values throw', () => {
  const msg = (v: unknown) => { try { parseDeviceInput(v); } catch (e) { return (e as Error).message; } return ''; };
  assert.match(msg({ ios: { name: 'iPhone 17' } }), /kind is required and is 'simulator' \| 'device', got undefined/);
  assert.match(msg({ ios: { name: 'iPhone 17', kind: 'emulator' } }), /kind is required and is 'simulator' \| 'device', got "emulator"/);
  assert.match(msg({ android: { name: 'Pixel 8', kind: 'simulator' } }), /kind is required and is 'emulator' \| 'device'/);
  assert.match(msg({ ios: { name: '', kind: 'simulator' } }), /name is a non-empty/);
  assert.match(msg({ ios: { name: 'x', kind: 'simulator', os: '' } }), /os is a non-empty/);
  assert.match(msg({ ios: { name: 'x', kind: 'simulator', model: 'y' } }), /unknown key 'model'/);
  assert.match(msg({ windows: { name: 'x', kind: 'device' } }), /unknown platform 'windows'/);
  assert.match(msg({ ios: 5 }), /expected \{ name: string, kind/);
});

test('the types reject a kind of the wrong platform', () => {
  // @ts-expect-error no emulator under ios
  const a: DeviceInput = { ios: { name: 'x', kind: 'emulator' } };
  // @ts-expect-error no simulator under android
  const b: DeviceInput = { android: { name: 'x', kind: 'simulator' } };
  // @ts-expect-error kind is required
  const c: DeviceInput = { ios: { name: 'x' } };
  // @ts-expect-error a string is no longer accepted per platform
  const d: DeviceInput = { ios: 'iPhone 17' };
  assert.ok([a, b, c, d].length);
});

test('distinctReferences: per platform, folded by name and kind', () => {
  const tests = [
    { title: 'a', devices: { android: droid('Pixel 8') } },
    { title: 'b', devices: { android: droid(' pixel  8') } },
    { title: 'c', devices: { ios: ios('iPhone 17'), android: droid('Pixel 6') } },
    { title: 'd' },
  ];
  assert.deepEqual(distinctReferences(tests, 'android').map((x) => [x.reference.name, x.titles]), [['Pixel 8', ['a', 'b']], ['Pixel 6', ['c']]]);
  assert.deepEqual(distinctReferences(tests, 'ios').map((x) => x.titles), [['c']]);
});

test('referenceStatusLines: none declared, matching device, other device, kind difference', () => {
  assert.match(referenceStatusLines([], [sim17])[0], /none declared.*enforced on every device/);
  const refs = [{ reference: ios('iPhone 17'), titles: ['t'] }];
  assert.deepEqual(referenceStatusLines(refs, [sim17]), ['Reference device: iPhone 17 (simulator) (perf.device in t)', '  iPhone 17: is the reference device: budgets enforced']);
  assert.match(referenceStatusLines(refs, [{ ...sim17, name: 'iPhone SE', model: 'iPhone SE' }])[1], /iPhone SE: not the reference device: budgets not enforced/);
  assert.match(referenceStatusLines([{ reference: ios('iPhone 17', 'device'), titles: ['t'] }], [sim17])[1], /not the reference device.*simulator vs physical device/);
  assert.match(referenceStatusLines(refs, [])[1], /no connected device/);
});

test('runDeviceFromDoctor reads model and OS from the profile rows', () => {
  const p = (label: string, value: string) => ({ label, value });
  assert.deepEqual(runDeviceFromDoctor({ id: 'emulator-5554', name: 'sdk gphone64', kind: 'android', profile: [p('model', 'Pixel 10 Pro'), p('android', '16')] }), { platform: 'android', kind: 'emulator', name: 'sdk gphone64', model: 'Pixel 10 Pro', id: 'emulator-5554', os: 'Android 16' });
  assert.deepEqual(runDeviceFromDoctor({ id: 'U', name: 'iPhone 17', kind: 'ios-simulator', profile: [p('model', 'iPhone 17'), p('runtime', 'iOS 26.0')] }), { platform: 'ios', kind: 'simulator', name: 'iPhone 17', id: 'U', os: 'iOS 26.0' });
  assert.deepEqual(runDeviceFromDoctor({ id: 'P', name: 'My phone', kind: 'ios-device', profile: [p('model', 'iPhone 17 (iPhone18,1)'), p('iOS', '26.0 (23A)')] }), { platform: 'ios', kind: 'device', name: 'My phone', model: 'iPhone 17', id: 'P', os: 'iOS 26.0' });
});

test('env plan shows the reference device and whether the connected device is it', () => {
  const out = renderEnvPlans([{ title: 'open', environment: undefined, reference: ios('iPhone 17') }], 'ios-simulator', [sim17], 'ios');
  assert.match(out, /Reference device: iPhone 17 \(simulator\) \(perf\.device in open\)\n  iPhone 17: is the reference device/);
  assert.match(renderEnvPlans([{ title: 'open', environment: undefined }], 'ios-simulator', [sim17], 'ios'), /none declared/);
});
