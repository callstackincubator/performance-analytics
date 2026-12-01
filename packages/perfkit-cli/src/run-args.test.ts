import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { selectionArgs, targetProblem } from './args.ts';
import { targetNames } from './e2e-config.ts';
import { agentDeviceStateDir, stopAgentDevice, useOwnAgentDeviceState } from './project.ts';

test('selectionArgs keeps files and selection flags, drops run-only flags and their values', () => {
  assert.deepEqual(
    selectionArgs(['--target', 'android', 'home.perf.ts', '--workers', '1', '--grep=start', '--headed', '--reporter', 'list', '--exclude-tag', 'slow', '--last-failed']),
    ['--target', 'android', 'home.perf.ts', '--grep=start', '--exclude-tag', 'slow', '--last-failed'],
  );
  assert.deepEqual(selectionArgs(['--trace', 'on', '--tag', 'perf']), ['--tag', 'perf']);
  assert.deepEqual(selectionArgs([]), []);
});

test('agent-device state dir: per project, stable, and an explicit value wins', () => {
  const a = agentDeviceStateDir('/p/a', '/home/u');
  assert.match(a, /^\/home\/u\/\.perfkit\/agent-device\/[0-9a-f]{8}$/);
  assert.equal(agentDeviceStateDir('/p/a', '/home/u'), a);
  assert.notEqual(agentDeviceStateDir('/p/b', '/home/u'), a);
  const env: NodeJS.ProcessEnv = {};
  useOwnAgentDeviceState('/p/a', env);
  assert.equal(env.AGENT_DEVICE_STATE_DIR, agentDeviceStateDir('/p/a'));
  const set: NodeJS.ProcessEnv = { AGENT_DEVICE_STATE_DIR: '/mine' };
  useOwnAgentDeviceState('/p/a', set);
  assert.equal(set.AGENT_DEVICE_STATE_DIR, '/mine');
});

test('stopAgentDevice stops the daemon of the state dir only when one was started', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ad-'));
  const calls: string[][] = [];
  const rec = (c: string, a: string[]): void => { calls.push([c, ...a]); };
  assert.equal(stopAgentDevice(dir, rec), false);
  assert.deepEqual(calls, []);
  writeFileSync(join(dir, 'daemon.json'), '{"pid":1}');
  assert.equal(stopAgentDevice(dir, rec), true);
  assert.deepEqual(calls, [['npx', '--no-install', 'agent-device', 'daemon', 'stop', '--state-dir', dir]]);
  assert.equal(stopAgentDevice(dir, () => { throw new Error('boom'); }), false);
});

test('run needs exactly one known --target', () => {
  const known = ['ios', 'android'];
  assert.equal(targetProblem(['--target', 'ios'], known), undefined);
  assert.equal(targetProblem(['home.perf.ts', '--target=android', '--runs', '3'], known), undefined);
  assert.match(targetProblem([], known)!, /needs exactly one --target.*Targets in e2e\.config\.ts: ios, android\..*--target ios/);
  assert.match(targetProblem(['--target'], known)!, /needs exactly one/);
  assert.match(targetProblem(['--target', 'ios', '--target', 'android'], known)!, /one --target, got ios, android/);
  assert.match(targetProblem(['--target', 'ios,android'], known)!, /one --target, got ios, android/);
  assert.match(targetProblem(['--target', 'web'], known)!, /unknown --target 'web'.*ios, android/);
  assert.equal(targetProblem(['--target', 'anything'], []), undefined, 'names unreadable: any one name passes');
  assert.match(targetProblem([], [])!, /Name a target from e2e\.config\.ts/);
});

test('targetNames reads the name of each target, not names nested inside it', () => {
  const text = `export default { targets: [\n { name: 'ios', engine: mobile({ platform: 'ios' }), app: { name: 'My App', bundleId: 'x' } },\n { name: "android", engine: mobile({ platform: 'android' }) },\n], name: 'ignored' };`;
  assert.deepEqual(targetNames(text), ['ios', 'android']);
  assert.deepEqual(targetNames('export default {}'), []);
});
