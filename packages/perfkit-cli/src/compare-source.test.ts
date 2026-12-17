import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { appArtifact, artifactHash, verifyInstalled, type CompareDevice } from './compare-device.ts';
import { appSource, type PrepareContext } from './compare-source.ts';
import { mocksHash, readManifest, writeBuildRecord, writeManifest, type ContractTest } from './manifest.ts';

const write = (root: string, rel: string, text: string): string => {
  const file = join(root, rel);
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, text);
  return file;
};
const tmp = () => mkdtempSync(join(tmpdir(), 'cmp-apps-'));
const phone: CompareDevice = { platform: 'android', kind: 'device', id: 'SERIAL', name: 'Pixel 8' };

test('appArtifact takes an .apk, a directory of split apks or an .app, and says what is wrong otherwise', () => {
  const dir = tmp();
  const apk = write(dir, 'base.apk', 'a');
  assert.deepEqual(appArtifact(apk), { platform: 'android', paths: [apk] });
  write(dir, 'splits/1-arm64.apk', 'b');
  write(dir, 'splits/0-base.apk', 'a');
  write(dir, 'splits/notes.txt', 'x');
  assert.deepEqual(appArtifact(join(dir, 'splits')), { platform: 'android', paths: [join(dir, 'splits/0-base.apk'), join(dir, 'splits/1-arm64.apk')] });
  write(dir, 'My.app/Info.plist', 'p');
  assert.deepEqual(appArtifact(join(dir, 'My.app')), { platform: 'ios', paths: [join(dir, 'My.app')] });
  assert.throws(() => appArtifact(join(dir, 'missing.apk')), /does not exist/);
  assert.throws(() => appArtifact(write(dir, 'app.aab', 'x')), /pass an \.apk/);
  mkdirSync(join(dir, 'empty'));
  assert.throws(() => appArtifact(join(dir, 'empty')), /pass an \.apk/);
});

test('artifactHash follows the contents, not the location', () => {
  const dir = tmp();
  const hash = (rel: string) => artifactHash(appArtifact(join(dir, rel)));
  write(dir, 'a/base.apk', 'same');
  write(dir, 'b/other.apk', 'same');
  write(dir, 'c/base.apk', 'changed');
  assert.equal(hash('a/base.apk'), hash('b/other.apk'));
  assert.notEqual(hash('a/base.apk'), hash('c/base.apk'));
  for (const d of ['x', 'y']) {
    write(dir, `${d}/My.app/Info.plist`, 'p');
    write(dir, `${d}/My.app/Frameworks/F/f`, d);
  }
  assert.notEqual(hash('x/My.app'), hash('y/My.app'), 'a nested file counts');
});

/** An adb that answers `pm path` with `paths` and `sha256sum` with what `hashOf` says. */
const adb = (paths: string[], hashOf: (path: string) => string) => (_cmd: string, args: string[]) => ({
  status: 0,
  stderr: '',
  stdout: args.includes('path') ? paths.map((p) => `package:${p}`).join('\n') : `${hashOf(args.at(-1)!.replaceAll("'", ''))}  file\n`,
});
const SHA_OF_A = 'ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb';

test('verifyInstalled: the installed app must be exactly the build that was installed', () => {
  const art = appArtifact(write(tmp(), 'base.apk', 'a'));
  const path = '/data/app/~~x==/com.app-y==/base.apk';
  verifyInstalled(phone, 'com.app', art, adb([path], () => SHA_OF_A));
  assert.throws(() => verifyInstalled(phone, 'com.app', art, adb([path], () => 'other')), /'com\.app' on Pixel 8 is another build/);
  assert.throws(() => verifyInstalled(phone, 'com.app', art, adb([], () => SHA_OF_A)), /'com\.app' on Pixel 8 is not installed/);
});

test('verifyInstalled: an iOS app must have the measured bundle id', () => {
  const sim: CompareDevice = { platform: 'ios', kind: 'simulator', id: 'U', name: 'iPhone' };
  const plist = (id: string) => () => ({ status: 0, stderr: '', stdout: `${id}\n` });
  verifyInstalled(sim, 'com.app', { platform: 'ios', paths: ['/x/My.app'] }, plist('com.app'));
  assert.throws(() => verifyInstalled(sim, 'com.app', { platform: 'ios', paths: ['/x/My.app'] }, plist('com.other')), /is 'com\.other', but e2e\.config\.ts measures 'com\.app'/);
});

/** A project with one mock-free contract, its build record (installed on the phone) and two apks. */
function project() {
  const root = tmp();
  const contract: ContractTest = { title: 'posts', mocks: {} };
  const tests = [{ id: 'posts', mocksHash: mocksHash({}, root) }];
  writeManifest(root, tests);
  writeBuildRecord(root, 'android', { id: 'b', builtAt: 't', appId: 'com.app', deviceKind: 'device', tests, filters: [], installedOn: ['SERIAL', 'OTHER'] });
  write(root, 'base.apk', 'a');
  write(root, 'head.apk', 'b');
  const ctx = (contracts: ContractTest[]) => ({ platform: 'android', device: phone, appId: 'com.app', contracts, filters: [], out: root, ui: {} }) as unknown as PrepareContext;
  return { root, contract, ctx };
}

test('appSource: the two files are the builds, named by path and content, and nothing is built', async () => {
  const { root, contract, ctx } = project();
  const source = appSource(root, { base: 'base.apk', head: 'head.apk' }, root);
  assert.equal(source.platform, 'android');
  assert.deepEqual([source.base.ref, source.base.app, source.head.ref, source.head.dirty], ['base.apk', true, 'head.apk', false]);
  assert.deepEqual(source.warnings, []);
  const builds = await source.prepare(ctx([contract]));
  assert.deepEqual(builds, { base: { platform: 'android', paths: [join(root, 'base.apk')] }, head: { platform: 'android', paths: [join(root, 'head.apk')] } });
  assert.deepEqual(readManifest(root)!.builds!.android!.installedOn, ['OTHER'], "the phone no longer has the project's own build");
});

test('appSource: the same app twice is allowed, and said', () => {
  const { root } = project();
  assert.match(appSource(root, { base: 'base.apk', head: 'base.apk' }, root).warnings[0], /same app/);
});

test('appSource: a bad path, mixed platforms, and contracts the builds were not made with are refused', async () => {
  const { root, ctx } = project();
  write(root, 'My.app/Info.plist', 'p');
  assert.throws(() => appSource(root, { base: 'nope.apk', head: 'head.apk' }, root), /--base-app: .*nope\.apk does not exist/);
  assert.throws(() => appSource(root, { base: 'base.apk', head: 'My.app' }, root), /same platform/);
  const source = appSource(root, { base: 'base.apk', head: 'head.apk' }, root);
  await assert.rejects(source.prepare(ctx([{ title: 'added later', mocks: {} }])), /must be built with this project's contracts[\s\S]*added later/);
});

