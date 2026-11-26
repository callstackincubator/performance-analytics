import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { selectionArgs } from './args.ts';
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
