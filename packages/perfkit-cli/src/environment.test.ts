import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assess, cooldownTimeoutMs, failureMessage, getDefaultEnvironment, iosInAppResults, splitEnvironment, mergeEnvironment, resolveEnforce, setDefaultEnvironment, toIosWanted, toWanted, validateEnvironment } from './environment.ts';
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

test('runInEnvironment: iOS prints the plan (checklist steps included) and applies otherApps/install over devicectl', async () => {
  const logs: string[] = [];
  const seen: any[] = [];
  const v = await runInEnvironment({ lowPower: 'off', doNotDisturb: true, otherApps: 'closed', install: 'clear-data' }, iosDevice, '/x', async () => 'ran', { ...iosDeps([res({ option: 'otherApps' })], seen), withEnvironment: (() => assert.fail('no adb on iOS')) as any, log: (m) => logs.push(m), env: {} });
  assert.equal(v, 'ran');
  assert.match(logs[0], /^perfkit-cli environment plan \(iPhone\):/);
  assert.match(logs[0], /lowPower\s+off\s+check\s+\(read from the app; turn it off in Settings > Battery/);
  assert.match(logs[0], /doNotDisturb\s+on\s+checklist\s+\(turn it on \(Control Center > Focus\)/);
  assert.match(logs[0], /otherApps\s+closed\s+set/);
  assert.deepEqual(seen[0], { udid: 'U', wanted: { appId: 'com.x', install: 'clear-data', otherApps: 'closed', app: '/b/X.app' } });
  assert.match(logs.join('\n'), /otherApps: set/);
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

test('runInEnvironment: iOS simulators list every option as unsupported: a warning, or a failure under enforce fail', async () => {
  const logs: string[] = [];
  const seen: any[] = [];
  const sim = { platform: 'ios', kind: 'simulator', id: 'S' };
  let ran = 0;
  await runInEnvironment({ otherApps: 'closed', screen: 'awake', enforce: 'warn' }, sim, '/x', async () => ran++, { applyIos: (() => assert.fail('no')) as any, log: (m) => logs.push(m), env: {}, onEnvironment: (o) => seen.push(o) });
  assert.equal(ran, 1);
  assert.match(logs.join('\n'), /plan \(iOS simulator\)[\s\S]*otherApps\s+closed\s+unsupported[\s\S]*warning, unsupported options are ignored[\s\S]*screen awake: unsupported on iOS simulator/);
  assert.deepEqual(seen[0].plan.map((l: any) => l.action), ['unsupported', 'unsupported']);
  await assert.rejects(runInEnvironment({ otherApps: 'closed', enforce: 'fail' }, sim, '/x', async () => ran++, { log: () => {}, env: {} }), /enforce: 'fail'[\s\S]*otherApps closed: unsupported on iOS simulator/);
  assert.equal(ran, 1);
  // CI turns auto into fail
  await assert.rejects(runInEnvironment({ screen: 'awake' }, sim, '/x', async () => ran++, { log: () => {}, env: { CI: '1' } }), /unsupported/);
});

test('runInEnvironment: Android cooldown is supported (no warning); an emulator behaves like a device', async () => {
  for (const kind of ['device', 'emulator']) {
    const logs: string[] = [];
    await runInEnvironment({ cooldown: {}, enforce: 'fail' }, { platform: 'android', kind, id: 'S1', appId: 'com.x' }, '/x', async () => 0, { withEnvironment: fakeWith([res({ option: 'install' })]), log: (m) => logs.push(m), env: {} });
    assert.match(logs[0], new RegExp(`plan \\(Android ${kind}\\)[\\s\\S]*cooldown\\s+≤120s\\s+set`));
    assert.doesNotMatch(logs.join('\n'), /unsupported/);
  }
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
  assert.equal(seen[1].kind, 'ios-device');
  assert.deepEqual(seen[1].plan.map((l: any) => [l.option, l.action]), [['screen', 'set'], ['install', 'set']]);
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

test('cooldown: opt-in object with a positive integer timeoutMs; default 120000; per-platform form allowed', () => {
  assert.deepEqual(validateEnvironment({ cooldown: { timeoutMs: 30000 } }), { cooldown: { timeoutMs: 30000 } });
  assert.equal(cooldownTimeoutMs(undefined), undefined, 'no cooldown unless asked');
  assert.equal(cooldownTimeoutMs({ screen: 'awake' }), undefined);
  assert.equal(cooldownTimeoutMs({ cooldown: {} }), 120000);
  assert.equal(cooldownTimeoutMs({ cooldown: { timeoutMs: 5000 } }), 5000);
  for (const bad of [true, 'yes', { timeoutMs: 0 }, { timeoutMs: 1.5 }, { timeoutMs: '5' }, { ms: 5 }, []]) assert.throws(() => validateEnvironment({ cooldown: bad }), /cooldown must be \{ timeoutMs/);
  const s = splitEnvironment({ cooldown: { ios: { timeoutMs: 60000 } }, screen: { ios: 'awake' }, network: 'online' });
  assert.deepEqual(s.platforms.ios, { cooldown: { timeoutMs: 60000 }, screen: 'awake' });
  assert.deepEqual(s.base, { network: 'online' });
  assert.equal(splitEnvironment({ cooldown: { timeoutMs: 1000 } }).base.cooldown?.timeoutMs, 1000, 'a plain { timeoutMs } is not mistaken for a platform key');
});

const snap = (over: object = {}) => ({ id: 1, tag: 'before', tm: 1, lowPower: false, network: 'wifi', idleTimerDisabled: true, ...over });

test('iosInAppResults: screen awake is applied when the app reads it back, failed when it does not', () => {
  const [ok] = iosInAppResults({ screen: 'awake' }, snap());
  assert.equal(ok.option, 'screen');
  assert.equal(ok.status, 'applied');
  const [bad] = iosInAppResults({ screen: 'awake' }, snap({ idleTimerDisabled: false }));
  assert.equal(bad.status, 'failed');
  assert.match(bad.error!, /idle timer is still enabled/);
  assert.equal(iosInAppResults({}, snap({ idleTimerDisabled: false })).length, 0, 'nothing is checked that was not asked for');
});

test('iosInAppResults: lowPower off and network online are read back; on / none are problems that assess() surfaces', () => {
  assert.deepEqual(iosInAppResults({ lowPower: 'off', network: 'online' }, snap()).map((r) => [r.option, r.status]), [['lowPower', 'already-set'], ['network', 'already-set']]);
  const r = iosInAppResults({ lowPower: 'off', network: 'online' }, snap({ lowPower: true, network: 'none' }));
  assert.deepEqual(r.map((x) => x.status), ['failed', 'failed']);
  assert.deepEqual(assess(r).problems.length, 2);
  assert.match(assess(r).problems.join('\n'), /Low Power Mode is on.*Settings > Battery/);
});

test('iosInAppResults: no state from the app skips every requested option (a problem, never silently passing)', () => {
  const r = iosInAppResults({ screen: 'awake', lowPower: 'off', network: 'online' }, undefined);
  assert.deepEqual(r.map((x) => x.status), ['skipped', 'skipped', 'skipped']);
  assert.equal(assess(r).problems.length, 3);
  assert.deepEqual(iosInAppResults({ network: 'offline', doNotDisturb: true }, snap()), [], 'offline / airplane / DND stay on the hand checklist');
});
