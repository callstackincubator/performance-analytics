import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveBuild, snapshotPodfileLock } from './build.ts';

const project = (podfile: boolean) => {
  const root = mkdtempSync(join(tmpdir(), 'perfkit-lab-build-'));
  writeFileSync(join(root, 'package.json'), JSON.stringify({ dependencies: { 'react-native': '1' } }));
  if (podfile) {
    mkdirSync(join(root, 'ios'));
    writeFileSync(join(root, 'ios', 'Podfile'), '');
  }
  return root;
};

test('iOS build with a Podfile: pod install in lab mode first, lab env on the build, lockfile restored afterwards', () => {
  const root = project(true);
  const r = resolveBuild({ platform: 'ios', root, baseEnv: {} });
  assert.deepEqual(r.before, { argv: ['pod', 'install'], cwd: join(root, 'ios') });
  assert.equal(r.env.PERFKIT_LAB, '1');
  assert.equal(r.env.LANG, 'en_US.UTF-8');
  assert.equal(r.env.LC_ALL, 'en_US.UTF-8'); // LC_ALL=C in the shell would otherwise win over LANG
  assert.equal(r.podfileLock, join(root, 'ios', 'Podfile.lock'));
});

test('no Podfile (Expo before prebuild) and Android builds get no pod step and no lab env', () => {
  assert.equal(resolveBuild({ platform: 'ios', root: project(false), baseEnv: {} }).before, undefined);
  const a = resolveBuild({ platform: 'android', root: project(true), baseEnv: {} });
  assert.equal(a.env.PERFKIT_LAB, undefined);
  assert.equal(a.podfileLock, undefined);
});

test('snapshotPodfileLock puts the lockfile back, or removes one that did not exist', () => {
  const root = project(true);
  const lock = join(root, 'ios', 'Podfile.lock');
  writeFileSync(lock, 'before');
  const restore = snapshotPodfileLock(lock);
  writeFileSync(lock, 'rewritten by pod install');
  restore();
  assert.equal(readFileSync(lock, 'utf8'), 'before');
  rmSync(lock);
  const none = snapshotPodfileLock(lock);
  writeFileSync(lock, 'new');
  none();
  assert.equal(existsSync(lock), false);
});
