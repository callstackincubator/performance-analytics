import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseEnvArgs } from './args.ts';
import { applyEnvironment, restoreFromFile, SNAPSHOT_NAME } from './env-run.ts';
import { packagesToStop, planOption, restoreSteps, snapshotFromProbes, verifyOption, verifyRestore, type EnvWanted, type Snapshot } from './env.ts';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Runner } from './doctor-probe.ts';

const ok = (out: string) => ({ ok: true as const, out });
const PROBES = {
  wifi_on: ok('1\n'), mobile_data: ok('1\n'), airplane_mode_on: ok('0\n'), low_power: ok('1\n'), low_power_sticky: ok('1\n'), zen_mode: ok('0\n'), stay_on_while_plugged_in: ok('15\n'),
  power: ok('  mWakefulness=Asleep\n'), packages: ok('package:com.barern\npackage:com.callstack.agentdevice.runner\npackage:com.other\npackage:com.z\n'),
};
const snap = (over: Record<string, string> = {}): Snapshot => snapshotFromProbes({ ...PROBES, ...Object.fromEntries(Object.entries(over).map(([k, v]) => [k, ok(v)])) });
const cmds = (p: ReturnType<typeof planOption>) => (p.kind === 'apply' ? p.steps.map((s) => s.args.join(' ')) : p);

test('snapshotFromProbes: values, null -> undefined, failed reads become errors', () => {
  const s = snapshotFromProbes({ ...PROBES, low_power: ok('null\n'), zen_mode: { ok: false, error: 'boom' } });
  assert.equal(s.settings.low_power, undefined);
  assert.equal(s.settings.stay_on_while_plugged_in, '15');
  assert.equal(s.errors.zen_mode, 'boom');
  assert.equal(s.wakefulness, 'Asleep');
  assert.deepEqual(s.packages, ['com.barern', 'com.callstack.agentdevice.runner', 'com.other', 'com.z']);
});

test('plan: network offline / online / airplane, and already-set', () => {
  assert.deepEqual(cmds(planOption('network', { network: 'offline' }, snap())), ['shell cmd connectivity airplane-mode disable', 'shell cmd wifi set-wifi-enabled disabled', 'shell svc data disable']);
  assert.deepEqual(cmds(planOption('network', { network: 'airplane' }, snap())), ['shell cmd connectivity airplane-mode enable']);
  assert.equal(planOption('network', { network: 'online' }, snap()).kind, 'already-set');
  assert.equal(planOption('network', { network: 'offline' }, snap({ wifi_on: '0\n', mobile_data: '0\n' })).kind, 'already-set');
});

test('plan: lowPower, screen, DND', () => {
  assert.deepEqual(cmds(planOption('lowPower', { lowPower: 'off' }, snap())), ['shell settings put global low_power 0', 'shell settings put global low_power_sticky 0']);
  assert.equal(planOption('lowPower', { lowPower: 'off' }, snap({ low_power: '0\n', low_power_sticky: '0\n' })).kind, 'already-set');
  assert.deepEqual(cmds(planOption('screen', { screen: 'awake' }, snap())), ['shell svc power stayon usb', 'shell input keyevent KEYCODE_WAKEUP']);
  assert.equal(planOption('screen', { screen: 'awake' }, snap({ stay_on_while_plugged_in: '2\n', power: 'mWakefulness=Awake' })).kind, 'already-set');
  assert.deepEqual(cmds(planOption('doNotDisturb', { doNotDisturb: true }, snap())), ['shell cmd notification set_dnd priority']);
  assert.equal(planOption('doNotDisturb', { doNotDisturb: false }, snap()).kind, 'already-set');
});

test('plan: otherApps skips the app under test and agentdevice tooling', () => {
  const w: EnvWanted = { otherApps: 'closed', appId: 'com.barern' };
  assert.deepEqual(packagesToStop(snap(), 'com.barern'), ['com.other', 'com.z']);
  assert.deepEqual(cmds(planOption('otherApps', w, snap())), ['shell am force-stop com.other', 'shell am force-stop com.z', 'shell am kill-all']);
});

test('plan: install keep / clear-data / fresh and missing inputs', () => {
  assert.equal(planOption('install', { install: 'keep' }, snap()).kind, 'already-set');
  assert.deepEqual(cmds(planOption('install', { install: 'clear-data', appId: 'com.barern' }, snap())), ['shell pm clear com.barern']);
  assert.deepEqual(cmds(planOption('install', { install: 'fresh', appId: 'com.barern', apk: '/a.apk' }, snap())), ['uninstall com.barern', 'install /a.apk']);
  assert.equal(planOption('install', { install: 'fresh', appId: 'com.barern' }, snap()).kind, 'skip');
  assert.equal(planOption('install', { install: 'clear-data' }, snap()).kind, 'skip');
});

test('plan: install fresh skips uninstall only when the app is known to be absent', () => {
  const fresh: EnvWanted = { install: 'fresh', appId: 'com.absent', apk: '/a.apk' };
  assert.deepEqual(cmds(planOption('install', fresh, snap())), ['install /a.apk']);
  const unread = snapshotFromProbes({ ...PROBES, packages: { ok: false as const, error: 'boom' } });
  assert.deepEqual(cmds(planOption('install', fresh, unread)), ['uninstall com.absent', 'install /a.apk']);
});

test('plan: a failed read skips only the option that needs it', () => {
  const s = snapshotFromProbes({ ...PROBES, zen_mode: { ok: false, error: 'denied' } });
  assert.match((planOption('doNotDisturb', { doNotDisturb: true }, s) as { reason: string }).reason, /zen_mode.*denied/);
  assert.equal(planOption('lowPower', { lowPower: 'off' }, s).kind, 'apply');
});

test('verify: catches values that did not take', () => {
  assert.equal(verifyOption('network', { network: 'offline' }, snap({ wifi_on: '0\n', mobile_data: '0\n' }), []), null);
  assert.match(verifyOption('network', { network: 'offline' }, snap({ wifi_on: '0\n' }), [])!, /mobile_data is 1/);
  assert.match(verifyOption('lowPower', { lowPower: 'off' }, snap(), [])!, /low_power is 1/);
  assert.match(verifyOption('screen', { screen: 'awake' }, snap({ stay_on_while_plugged_in: '2\n' }), [])!, /Asleep/);
  assert.equal(verifyOption('screen', { screen: 'awake' }, snap({ stay_on_while_plugged_in: '2\n', power: 'mWakefulness=Awake' }), []), null);
  assert.match(verifyOption('doNotDisturb', { doNotDisturb: true }, snap(), [])!, /zen_mode is 0/);
  assert.equal(verifyOption('install', { install: 'clear-data' }, snap(), ['Success\n']), null);
  assert.match(verifyOption('install', { install: 'clear-data' }, snap(), ['Failed\n'])!, /Failed/);
  assert.match(verifyOption('install', { install: 'fresh', appId: 'com.nope' }, snap(), [])!, /not installed/);
  assert.match(verifyOption('doNotDisturb', { doNotDisturb: true }, snapshotFromProbes({ ...PROBES, zen_mode: { ok: false, error: 'x' } }), [])!, /could not read back/);
});

test('restore: by value, stay_on goes 2 -> 15, nothing for otherApps/install', () => {
  const s = snap();
  assert.deepEqual((restoreSteps('screen', s) as { args: string[] }[]).map((x) => x.args[1]), ['settings put global stay_on_while_plugged_in 15']);
  assert.deepEqual((restoreSteps('lowPower', s) as { args: string[] }[]).map((x) => x.args[1]), ['settings put global low_power 1', 'settings put global low_power_sticky 1']);
  assert.deepEqual((restoreSteps('doNotDisturb', snap({ zen_mode: '3\n' })) as { args: string[] }[]).map((x) => x.args[1]), ['cmd notification set_dnd alarms']);
  assert.ok('nothing' in (restoreSteps('otherApps', s) as object));
  assert.ok('nothing' in (restoreSteps('install', s) as object));
  const airplaneOn = restoreSteps('network', snap({ airplane_mode_on: '1\n' })) as { args: string[] }[];
  assert.match(airplaneOn.at(-1)!.args[1], /airplane-mode enable/);
  assert.match((restoreSteps('network', s) as { args: string[] }[])[0].args[1], /airplane-mode disable/);
  assert.equal(verifyRestore('screen', s, snap()), null);
  assert.match(verifyRestore('screen', s, snap({ stay_on_while_plugged_in: '2\n' }))!, /stay_on_while_plugged_in is 2, snapshot had 15/);
});

/** A fake phone: `adb -s S shell <cmd>` reads/writes a settings map. */
function fakePhone(init: Record<string, string>, fail?: string): { run: Runner; state: Record<string, string>; log: string[] } {
  const state = { ...init };
  const log: string[] = [];
  const run: Runner = async (_c, args) => {
    const cmd = args.slice(3).join(' ');
    log.push(cmd);
    if (fail && cmd.includes(fail)) throw new Error(`fail: ${cmd}`);
    let m: RegExpExecArray | null;
    if ((m = /^settings get global (\w+)$/.exec(cmd))) return `${state[m[1]] ?? 'null'}\n`;
    if (cmd === 'dumpsys power') return `  mWakefulness=${state.wake}\n`;
    if (cmd === 'pm list packages -3') return 'package:com.barern\npackage:com.other\n';
    if ((m = /^settings put global (\w+) (\S+)$/.exec(cmd))) state[m[1]] = m[2];
    else if ((m = /^cmd wifi set-wifi-enabled (\w+)$/.exec(cmd))) state.wifi_on = m[1] === 'enabled' ? '1' : '0';
    else if ((m = /^svc data (\w+)$/.exec(cmd))) state.mobile_data = m[1] === 'enable' ? '1' : '0';
    else if ((m = /^cmd connectivity airplane-mode (\w+)$/.exec(cmd))) state.airplane_mode_on = m[1] === 'enable' ? '1' : '0';
    else if ((m = /^cmd notification set_dnd (\w+)$/.exec(cmd))) state.zen_mode = { off: '0', priority: '1' }[m[1]!] ?? '0';
    else if (cmd === 'svc power stayon usb') state.stay_on_while_plugged_in = '2';
    else if (cmd === 'input keyevent KEYCODE_WAKEUP') state.wake = 'Awake';
    else if (cmd.startsWith('pm clear')) return 'Success\n';
    return '';
  };
  return { run, state, log };
}
const PHONE = { wifi_on: '1', mobile_data: '1', airplane_mode_on: '0', low_power: '1', low_power_sticky: '1', zen_mode: '0', stay_on_while_plugged_in: '15', wake: 'Asleep' };
const WANTED: EnvWanted = { network: 'offline', lowPower: 'off', screen: 'awake', doNotDisturb: true, otherApps: 'closed', install: 'clear-data', appId: 'com.barern' };

test('apply then restore on a fake phone: results, snapshot file, restored values', async () => {
  const phone = fakePhone(PHONE);
  const dir = mkdtempSync(join(tmpdir(), 'perfkit-env-'));
  const { results, file } = await applyEnvironment({ serial: 'S', wanted: WANTED, outDir: dir, run: phone.run });
  assert.deepEqual(results.map((r) => [r.option, r.status]), [['network', 'applied'], ['lowPower', 'applied'], ['screen', 'applied'], ['doNotDisturb', 'applied'], ['otherApps', 'applied'], ['install', 'applied']]);
  assert.ok(file.endsWith(SNAPSHOT_NAME));
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).snapshot.settings.low_power, '1');
  assert.equal(phone.state.low_power, '0');
  assert.equal(phone.state.stay_on_while_plugged_in, '2');
  const restored = await restoreFromFile(file, phone.run);
  assert.deepEqual(restored.map((r) => [r.option, r.status]), [['network', 'restored'], ['lowPower', 'restored'], ['screen', 'restored'], ['doNotDisturb', 'restored'], ['otherApps', 'nothing-to-restore'], ['install', 'nothing-to-restore']]);
  for (const k of ['wifi_on', 'mobile_data', 'airplane_mode_on', 'low_power', 'low_power_sticky', 'zen_mode', 'stay_on_while_plugged_in']) assert.equal(phone.state[k], (PHONE as Record<string, string>)[k], k);
});

test('apply: a failing step is reported failed and the other options still run; second apply is already-set', async () => {
  const phone = fakePhone(PHONE, 'svc power stayon');
  const dir = mkdtempSync(join(tmpdir(), 'perfkit-env-'));
  const { results } = await applyEnvironment({ serial: 'S', wanted: { screen: 'awake', lowPower: 'off' }, outDir: dir, run: phone.run });
  assert.equal(results.find((r) => r.option === 'screen')!.status, 'failed');
  assert.match(results.find((r) => r.option === 'screen')!.error!, /stayon/);
  assert.equal(results.find((r) => r.option === 'lowPower')!.status, 'applied');
  const again = await applyEnvironment({ serial: 'S', wanted: { lowPower: 'off' }, outDir: dir, run: phone.run });
  assert.equal(again.results[0].status, 'already-set');
});

test('restore after a crash mid-apply: the file already lists the option being applied', async () => {
  const phone = fakePhone(PHONE);
  const dir = mkdtempSync(join(tmpdir(), 'perfkit-env-'));
  const crashing: Runner = async (c, a) => {
    if (a.join(' ').includes('input keyevent')) throw Object.assign(new Error('killed'), { crash: true });
    return phone.run(c, a);
  };
  await applyEnvironment({ serial: 'S', wanted: { screen: 'awake' }, outDir: dir, run: crashing });
  assert.equal(phone.state.stay_on_while_plugged_in, '2');
  const restored = await restoreFromFile(join(dir, SNAPSHOT_NAME), phone.run);
  assert.equal(restored[0].status, 'restored');
  assert.equal(phone.state.stay_on_while_plugged_in, '15');
});

test('parseEnvArgs', () => {
  assert.deepEqual(parseEnvArgs(['apply', '--device', 'S', '--options', '{"a":1}']), { action: 'apply', device: 'S', options: '{"a":1}' });
  assert.equal(parseEnvArgs(['restore']), '--device <serial> is required');
  assert.equal(parseEnvArgs(['nope']), 'expected plan, apply or restore');
});

test('apply: install fresh with a missing apk file is skipped and never uninstalls', async () => {
  const phone = fakePhone(PHONE);
  const seen: string[][] = [];
  const run: Runner = (c, args) => (seen.push(args), phone.run(c, args));
  const dir = mkdtempSync(join(tmpdir(), 'perfkit-env-'));
  const { results } = await applyEnvironment({ serial: 'S', wanted: { install: 'fresh', appId: 'com.barern', apk: join(dir, 'nope.apk') }, outDir: dir, run });
  assert.equal(results[0].status, 'skipped');
  assert.match(results[0].error!, /apk not found/);
  assert.ok(!seen.some((a) => a.includes('uninstall') || a.includes('install')), seen.map((a) => a.join(' ')).join('\n'));
});
