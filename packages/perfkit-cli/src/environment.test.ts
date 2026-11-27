import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assess, failureMessage, getDefaultEnvironment, iosChecklist, mergeEnvironment, resolveEnforce, setDefaultEnvironment, toIosWanted, toWanted, validateEnvironment } from './environment.ts';
import { runInEnvironment } from './environment-run.ts';
import { Scopes } from './scope.ts';
import type { EnvResult } from './env-run.ts';

test('validateEnvironment: accepts the API, names bad keys and values', () => {
  assert.deepEqual(validateEnvironment({ network: 'online', lowPower: 'off', screen: 'awake', doNotDisturb: true, otherApps: 'closed', install: 'fresh', apk: 'a.apk', enforce: 'auto' }).network, 'online');
  assert.deepEqual(validateEnvironment({ network: undefined }), {});
  assert.throws(() => validateEnvironment({ network: 'wifi' }), /network must be 'online' \| 'offline' \| 'airplane', got "wifi"/);
  assert.throws(() => validateEnvironment({ reboot: true }), /unknown option 'reboot'/);
  assert.throws(() => validateEnvironment({ doNotDisturb: 'yes' }), /doNotDisturb must be a boolean/);
  assert.throws(() => validateEnvironment(null), /expected an object/);
});

test('mergeEnvironment: later wins per key, undefined layers skipped', () => {
  assert.equal(mergeEnvironment(undefined, undefined), undefined);
  assert.deepEqual(mergeEnvironment({ network: 'online', screen: 'awake' }, undefined, { network: 'offline' }), { network: 'offline', screen: 'awake' });
});

test('resolveEnforce: auto follows CI', () => {
  assert.equal(resolveEnforce(undefined, {}), 'warn');
  assert.equal(resolveEnforce('auto', { CI: 'true' }), 'fail');
  assert.equal(resolveEnforce('auto', { CI: '1' }), 'fail');
  assert.equal(resolveEnforce('auto', { CI: '' }), 'warn');
  assert.equal(resolveEnforce('auto', { CI: 'false' }), 'warn');
  assert.equal(resolveEnforce('warn', { CI: 'true' }), 'warn');
  assert.equal(resolveEnforce('fail', {}), 'fail');
});

test('toWanted: install defaults to clear-data, enforce is not passed on', () => {
  assert.deepEqual(toWanted({ network: 'offline', enforce: 'fail' }, 'com.x'), { appId: 'com.x', install: 'clear-data', network: 'offline' });
  assert.deepEqual(toWanted({ install: 'fresh', apk: 'a.apk' }, 'com.x'), { appId: 'com.x', install: 'fresh', apk: 'a.apk' });
});

test('toIosWanted: install defaults to clear-data, only otherApps/appId/app pass', () => {
  assert.deepEqual(toIosWanted({ network: 'offline', otherApps: 'closed' }, 'com.x', '/a.app'), { appId: 'com.x', install: 'clear-data', otherApps: 'closed', app: '/a.app' });
  assert.deepEqual(toIosWanted({ install: 'keep' }, 'com.x'), { appId: 'com.x', install: 'keep' });
});

test('iosChecklist: only what perfkit-cli cannot set; otherApps and install are applied, not listed', () => {
  const l = iosChecklist({ network: 'airplane', lowPower: 'off', screen: 'awake', doNotDisturb: true, otherApps: 'closed', install: 'fresh' });
  assert.equal(l.length, 4);
  assert.match(l.join('\n'), /Low Power Mode off/);
  assert.match(l.join('\n'), /Do Not Disturb/);
  assert.deepEqual(iosChecklist({}), []);
});

const res = (over: Partial<EnvResult>): EnvResult => ({ option: 'network', status: 'applied', before: 'a', after: 'b', ...over });

test('assess: failed and skipped are problems, applied/already-set are not', () => {
  const a = assess([res({}), res({ option: 'screen', status: 'already-set', before: 's', after: 's' }), res({ option: 'lowPower', status: 'failed', error: 'low_power is 1, wanted 0' }), res({ option: 'install', status: 'skipped', error: 'install needs appId' })]);
  assert.equal(a.applied.length, 2);
  assert.deepEqual(a.problems, ['lowPower: did not take: low_power is 1, wanted 0', 'install: could not be applied: install needs appId']);
  assert.match(failureMessage(a.problems), /not measuring/);
});

const android = { platform: 'android', id: 'S1', appId: 'com.x' };
const fakeWith = (results: EnvResult[], calls: string[] = []) =>
  (async (o: any, fn: any) => {
    calls.push('apply');
    try {
      const value = await fn(results);
      calls.push('restore');
      return { value, results, restore: [] };
    } catch (error) {
      calls.push('restore');
      return { error, results, restore: [] };
    }
  }) as any;

test('runInEnvironment: no config just runs', async () => {
  assert.equal(await runInEnvironment(undefined, android, '/x', async () => 7, { withEnvironment: (() => assert.fail('no')) as any }), 7);
});

test('runInEnvironment: warn continues, fail stops before fn, both restore', async () => {
  const bad = [res({ status: 'failed', error: 'nope' })];
  const logs: string[] = [];
  let ran = 0;
  const calls: string[] = [];
  await runInEnvironment({ network: 'offline', enforce: 'warn' }, android, '/x', async () => ran++, { withEnvironment: fakeWith(bad, calls), log: (m) => logs.push(m), env: {} });
  assert.equal(ran, 1);
  assert.match(logs.join('\n'), /warning, measuring anyway[\s\S]*nope/);
  const calls2: string[] = [];
  await assert.rejects(runInEnvironment({ network: 'offline', enforce: 'auto' }, android, '/x', async () => ran++, { withEnvironment: fakeWith(bad, calls2), log: () => {}, env: { CI: '1' } }), /enforce: 'fail'[\s\S]*network: did not take: nope/);
  assert.equal(ran, 1);
  assert.deepEqual(calls2, ['apply', 'restore']);
});

test('runInEnvironment: fn failure is rethrown after restore; auto is warn without CI', async () => {
  const calls: string[] = [];
  await assert.rejects(runInEnvironment({ screen: 'awake' }, android, '/x', async () => { throw new Error('boom'); }, { withEnvironment: fakeWith([res({})], calls), log: () => {}, env: {} }), /boom/);
  assert.deepEqual(calls, ['apply', 'restore']);
});

test('runInEnvironment: passes the wanted state and a per-device snapshot dir', async () => {
  let seen: any;
  await runInEnvironment({ lowPower: 'off' }, android, '/root', async () => 0, { withEnvironment: (async (o: any, fn: any) => { seen = o; return { value: await fn([]), results: [], restore: [] }; }) as any, log: () => {}, env: {} });
  assert.deepEqual(seen.wanted, { appId: 'com.x', install: 'clear-data', lowPower: 'off' });
  assert.equal(seen.serial, 'S1');
  assert.equal(seen.outDir, '/root/.perfkit/env/S1');
});

const iosDevice = { platform: 'ios', kind: 'device', id: 'U', appId: 'com.x' };
const iosDeps = (results: EnvResult[], seen: any[] = []) => ({
  applyIos: (async (o: any) => { seen.push(o); return results; }) as any,
  resolveIosApp: (async () => '/b/X.app') as any,
});

test('runInEnvironment: iOS prints the checklist for the rest and applies otherApps/install over devicectl', async () => {
  const logs: string[] = [];
  const seen: any[] = [];
  const v = await runInEnvironment({ lowPower: 'off', doNotDisturb: true, otherApps: 'closed', install: 'clear-data' }, iosDevice, '/x', async () => 'ran', { ...iosDeps([res({ option: 'otherApps' })], seen), withEnvironment: (() => assert.fail('no adb on iOS')) as any, log: (m) => logs.push(m), env: {} });
  assert.equal(v, 'ran');
  assert.match(logs[0], /\[ \] Turn Low Power Mode off/);
  assert.match(logs[0], /\[ \] Enable Do Not Disturb/);
  assert.doesNotMatch(logs[0], /otherApps|install/);
  assert.deepEqual(seen[0], { udid: 'U', wanted: { appId: 'com.x', install: 'clear-data', otherApps: 'closed', app: '/b/X.app' } });
  assert.match(logs[1], /otherApps: applied/);
});

test('runInEnvironment: iOS failed/skipped options warn, or stop before fn under fail; checklist alone never fails', async () => {
  const bad = [res({ option: 'install', status: 'skipped', error: 'app not found' })];
  const logs: string[] = [];
  let ran = 0;
  await runInEnvironment({ enforce: 'warn', install: 'clear-data' }, iosDevice, '/x', async () => ran++, { ...iosDeps(bad), log: (m) => logs.push(m), env: {} });
  assert.equal(ran, 1);
  assert.match(logs.join('\n'), /warning, measuring anyway[\s\S]*install: could not be applied: app not found/);
  await assert.rejects(runInEnvironment({ enforce: 'auto', install: 'clear-data' }, iosDevice, '/x', async () => ran++, { ...iosDeps(bad), log: () => {}, env: { CI: '1' } }), /enforce: 'fail'[\s\S]*install: could not be applied/);
  assert.equal(ran, 1);
  assert.equal(await runInEnvironment({ lowPower: 'off', install: 'keep', enforce: 'fail' }, iosDevice, '/x', async () => 'ok', { applyIos: (() => assert.fail('nothing to apply')) as any, log: () => {}, env: {} }), 'ok');
});

test('runInEnvironment: iOS simulators are ignored', async () => {
  const logs: string[] = [];
  await runInEnvironment({ otherApps: 'closed', enforce: 'fail' }, { platform: 'ios', kind: 'simulator', id: 'S' }, '/x', async () => 0, { applyIos: (() => assert.fail('no')) as any, log: (m) => logs.push(m), env: {} });
  assert.match(logs[0], /simulators/);
});

test('runInEnvironment: unknown platform warns and runs', async () => {
  const logs: string[] = [];
  assert.equal(await runInEnvironment({ screen: 'awake', enforce: 'fail' }, undefined, '/x', async () => 1, { log: (m) => logs.push(m), env: {} }), 1);
  assert.match(logs[0], /not applied/);
});

test('scopes: perf.environment merges file -> describe, guards running, validates', () => {
  const s = new Scopes();
  s.environment({ network: 'online', screen: 'awake' }, '/f.ts');
  s.describe('d', () => s.environment({ network: 'offline' }, '/f.ts'), '/f.ts');
  assert.deepEqual(s.resolve('/f.ts', 't').environment, { network: 'online', screen: 'awake' });
  s.describe('d2', () => {
    s.environment({ network: 'offline' }, '/f.ts');
    assert.deepEqual(s.resolve('/f.ts', 't').environment, { network: 'offline', screen: 'awake' });
  }, '/f.ts');
  assert.throws(() => s.environment({ network: 'x' as any }, '/f.ts'), /network must be/);
  s.begin();
  assert.throws(() => s.environment({}, '/f.ts'), /perf.environment\(\) was called while/);
});

test('project defaults: set, validated, cleared', () => {
  setDefaultEnvironment({ network: 'online' });
  assert.deepEqual(getDefaultEnvironment(), { network: 'online' });
  assert.throws(() => setDefaultEnvironment({ network: 'nope' as any }), /perfReporter\(\{ environment \}\)/);
  setDefaultEnvironment(undefined);
  assert.equal(getDefaultEnvironment(), undefined);
});

test('runInEnvironment: onEnvironment gets the resolved enforce and results, or a note when nothing was applied', async () => {
  const seen: any[] = [];
  const results = [res({ status: 'already-set' })];
  await runInEnvironment({ screen: 'awake' }, android, '/x', async () => 0, { withEnvironment: fakeWith(results, []), log: () => {}, env: { CI: '1' }, onEnvironment: (o) => seen.push(o) });
  assert.equal(seen[0].enforce, 'fail');
  assert.deepEqual(seen[0].results, results);
  await runInEnvironment({ screen: 'awake', install: 'keep' }, iosDevice, '/x', async () => 0, { log: () => {}, env: {}, onEnvironment: (o) => seen.push(o) });
  assert.equal(seen[1].enforce, 'warn');
  assert.match(seen[1].note, /iOS/);
  assert.deepEqual(seen[1].results, []);
  await runInEnvironment({ otherApps: 'closed' }, iosDevice, '/x', async () => 0, { ...iosDeps(results), log: () => {}, env: {}, onEnvironment: (o) => seen.push(o) });
  assert.deepEqual(seen[2].results, results); // iOS results flow to the report like Android's
});

test('runInEnvironment: a phone defaults to install keep (no uninstall, no trust reset) and says so; an explicit install is honoured', async () => {
  const logs: string[] = [];
  await runInEnvironment({ network: 'online' }, iosDevice, '/x', async () => 'ok', { applyIos: (() => assert.fail('keep: nothing to apply')) as any, log: (m) => logs.push(m), env: {} });
  assert.match(logs.join('\n'), /install defaults to 'keep'[\s\S]*developer-profile trust/);
  const seen: any[] = [];
  await runInEnvironment({ otherApps: 'closed' }, iosDevice, '/x', async () => 'ok', { ...iosDeps([res({ option: 'otherApps' })], seen), log: () => {}, env: {} });
  assert.equal(seen[0].wanted.install, 'keep');
  const seen2: any[] = [];
  await runInEnvironment({ install: 'fresh' }, iosDevice, '/x', async () => 'ok', { ...iosDeps([res({ option: 'install' })], seen2), log: () => {}, env: {} });
  assert.equal(seen2[0].wanted.install, 'fresh');
});
