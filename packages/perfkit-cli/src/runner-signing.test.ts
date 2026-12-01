import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BUNDLE_VAR,
  TEAM_VAR,
  isPhysicalIos,
  parseCodesignTeam,
  parsePbxprojTeam,
  parsePhysicalDevices,
  parsePsEnv,
  planRunnerSigning,
  runIncludesIos,
} from './runner-signing.ts';

const phone = "Hur's iPhone 17 pro max";
const physical = ["Hur's iPhone 17 Pro Max", '00008150-000A5C3421B8C01C'];

test('signing: a simulator or no iOS target needs nothing', () => {
  assert.deepEqual(planRunnerSigning({ env: {}, device: 'iPhone 17 Pro', physical, appTeam: 'T1' }), { env: {}, notes: [] });
  assert.deepEqual(planRunnerSigning({ env: {}, physical, appTeam: 'T1' }), { env: {}, notes: [] });
});

test('signing: a physical iPhone matches by name (any case) or phone UDID', () => {
  assert.equal(isPhysicalIos(phone, physical), true);
  assert.equal(isPhysicalIos('00008150-000A5C3421B8C01C', []), true);
  assert.equal(isPhysicalIos('3ECD29F0-5FF5-4DA7-BFA9-C58C8202648A', []), false);
  assert.equal(isPhysicalIos('iPhone 17 Pro', physical), false);
});

test('signing: team from the built app wins over the project; bundle id defaults per team', () => {
  const p = planRunnerSigning({ env: {}, device: phone, physical, appTeam: '256PKG3W2C', projectTeam: 'OTHER' });
  assert.deepEqual(p.env, { [TEAM_VAR]: '256PKG3W2C', [BUNDLE_VAR]: 'com.perfkit.runner.256pkg3w2c' });
  assert.match(p.notes[0], /Team +256PKG3W2C \(from the built app\)/);
  assert.equal(p.problem, undefined);
  assert.equal(planRunnerSigning({ env: {}, device: phone, physical, projectTeam: 'PROJ' }).env[TEAM_VAR], 'PROJ');
});

test('signing: shell vars are kept and not re-set', () => {
  const p = planRunnerSigning({ env: { [TEAM_VAR]: 'SHELL', [BUNDLE_VAR]: 'com.me.runner' }, device: phone, physical, appTeam: 'APP' });
  assert.deepEqual(p, { env: {}, notes: [] });
  const onlyTeam = planRunnerSigning({ env: { [TEAM_VAR]: 'SHELL' }, device: phone, physical, appTeam: 'APP' });
  assert.deepEqual(onlyTeam.env, { [BUNDLE_VAR]: 'com.perfkit.runner.shell' });
});

test('signing: no team anywhere fails early with how to fix it', () => {
  const p = planRunnerSigning({ env: {}, device: phone, physical });
  assert.match(p.problem ?? '', /no Apple team found[\s\S]*perfkit-cli build ios --device[\s\S]*AGENT_DEVICE_IOS_TEAM_ID/);
});

test('signing: a running daemon with other signing is reported with the stop command; a matching one is fine', () => {
  const daemon = { pid: 42, stateDir: '/h/.agent-device', env: {} };
  const p = planRunnerSigning({ env: {}, device: phone, physical, appTeam: 'T1', daemon });
  assert.match(p.problem ?? '', /pid 42[\s\S]*team none, com\.callstack\.agentdevice\.runner[\s\S]*daemon stop --state-dir \/h\/\.agent-device/);
  assert.equal(p.staleDaemon, true, 'a mismatched daemon is flagged so perfkit-cli run can restart it');
  const same = planRunnerSigning({ env: {}, device: phone, physical, appTeam: 'T1', daemon: { ...daemon, env: { [TEAM_VAR]: 'T1', [BUNDLE_VAR]: 'com.perfkit.runner.t1' } } });
  assert.equal(same.problem, undefined);
  const unread = planRunnerSigning({ env: {}, device: phone, physical, appTeam: 'T1', daemon: { pid: 42, stateDir: '/s' } });
  assert.equal(unread.problem, undefined);
  assert.match(unread.notes.at(-1) ?? '', /could not be read/);
});

test('signing parsers: codesign, pbxproj, devicectl, ps', () => {
  assert.equal(parseCodesignTeam('Executable=/a\nTeamIdentifier=256PKG3W2C\nSealed Resources'), '256PKG3W2C');
  assert.equal(parseCodesignTeam('TeamIdentifier=not set\n'), undefined);
  assert.equal(parsePbxprojTeam('DEVELOPMENT_TEAM = "";\nDEVELOPMENT_TEAM = 256PKG3W2C;'), '256PKG3W2C');
  assert.equal(parsePbxprojTeam('nothing'), undefined);
  const json = JSON.stringify({ result: { devices: [
    { deviceProperties: { name: 'Phone' }, hardwareProperties: { reality: 'physical', udid: 'U1' } },
    { deviceProperties: { name: 'Sim' }, hardwareProperties: { reality: 'virtual', udid: 'U2' } },
  ] } });
  assert.deepEqual(parsePhysicalDevices(json), ['Phone', 'U1']);
  assert.deepEqual(parsePhysicalDevices('not json'), []);
  assert.deepEqual(parsePsEnv('node daemon.js HOME=/h AGENT_DEVICE_IOS_TEAM_ID=T1 AGENT_DEVICE_IOS_BUNDLE_ID=com.x'), { [TEAM_VAR]: 'T1', [BUNDLE_VAR]: 'com.x' });
});

test('signing: the run includes iOS unless --target names another target', () => {
  assert.equal(runIncludesIos([]), true);
  assert.equal(runIncludesIos(['--target', 'ios']), true);
  assert.equal(runIncludesIos(['--target=iphone-real']), true);
  assert.equal(runIncludesIos(['--target', 'android']), false);
});

test('signing: reuses an installed runner instead of adding an app', async () => {
  const { findInstalledRunner, parseInstalledApps, isMaxAppsError } = await import('./runner-signing.ts');
  const installed = ['com.apple.mobilesafari', 'com.hur.agentdevice.runner.uitests.xctrunner', 'com.hur.agentdevice.runner'];
  assert.equal(findInstalledRunner(installed), 'com.hur.agentdevice.runner');
  assert.equal(findInstalledRunner(['com.apple.mobilesafari']), undefined);
  assert.equal(findInstalledRunner(['x', 'com.hurali.agentdevice.runner.uitests.xctrunner']), 'com.hurali.agentdevice.runner');
  const p = planRunnerSigning({ env: {}, device: phone, physical, appTeam: 'T1', installed });
  assert.equal(p.env[BUNDLE_VAR], 'com.hur.agentdevice.runner');
  assert.match(p.notes.join('\n'), /already on the phone/);
  const none = planRunnerSigning({ env: {}, device: phone, physical, appTeam: 'T1', installed: ['com.apple.mobilesafari'] });
  assert.equal(none.env[BUNDLE_VAR], 'com.perfkit.runner.t1');
  assert.match(none.notes.join('\n'), /3 apps per device/);
  assert.equal(planRunnerSigning({ env: { [BUNDLE_VAR]: 'com.me.r' }, device: phone, physical, appTeam: 'T1', installed }).env[BUNDLE_VAR], undefined);
  assert.deepEqual(parseInstalledApps('{"result":{"apps":[{"bundleIdentifier":"a.b"},{}]}}'), ['a.b']);
  assert.deepEqual(parseInstalledApps('nope'), []);
  assert.equal(isMaxAppsError('MIInstallerErrorDomain 13: This device has reached the maximum number of installed apps using a free developer profile'), true);
});

test('signing notes: a short block, the 3-app warning only when a runner must be added', () => {
  const add = planRunnerSigning({ env: {}, device: phone, physical, appTeam: 'T1', installed: ['com.apple.mobilesafari'] }).notes;
  assert.deepEqual(add.slice(0, 3), ['Team    T1 (from the built app)', 'Runner  com.perfkit.runner.t1', `Override with ${TEAM_VAR} / ${BUNDLE_VAR}`]);
  assert.match(add[3], /3 apps per device/);
  const reuse = planRunnerSigning({ env: {}, device: phone, physical, appTeam: 'T1', installed: ['com.hur.agentdevice.runner'] }).notes;
  assert.equal(reuse.length, 3);
  assert.match(reuse[1], /already on the phone/);
});
