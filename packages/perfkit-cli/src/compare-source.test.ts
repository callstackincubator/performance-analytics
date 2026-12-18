import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { appArtifact, artifactHash, findBuiltApk, installArtifact, verifyInstalled, type CompareDevice } from './compare-device.ts';
import { appSource, baseBuildDirs, cacheHeadAsBase, type PrepareContext } from './compare-source.ts';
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

test('installArtifact: an install that loses the device is tried again once it is back, and no other is', () => {
  const art = { platform: 'android' as const, paths: ['/apps/base.apk'] };
  const fault = "adb.orig: protocol fault (couldn't read status): Connection reset by peer";
  /** An adb whose installs fail with `outputs`, one each, and then work. */
  const flaky = (outputs: string[]) => {
    const calls: string[] = [];
    const exec = (_cmd: string, args: string[]) => {
      calls.push(args.slice(2).join(' '));
      const failure = args[2] === 'install-multiple' ? outputs.shift() : undefined;
      return { status: failure === undefined ? 0 : 1, stdout: '', stderr: failure ?? '' };
    };
    return { calls, exec };
  };
  const install = 'install-multiple -r -d /apps/base.apk';

  const dropped = flaky([fault, fault]);
  installArtifact(phone, 'com.app', art, dropped.exec);
  assert.deepEqual(dropped.calls, ['shell am force-stop com.app', install, 'wait-for-device', install, 'wait-for-device', install]);
  assert.throws(() => installArtifact(phone, 'com.app', art, flaky([fault, fault, fault]).exec), /installing the apk failed[\s\S]*protocol fault/);
  const refused = flaky(['Failure [INSTALL_FAILED_INSUFFICIENT_STORAGE]']);
  assert.throws(() => installArtifact(phone, 'com.app', art, refused.exec), /INSUFFICIENT_STORAGE/);
  assert.deepEqual(refused.calls, ['shell am force-stop com.app', install]);
});

test('verifyInstalled: the installed app must be exactly the build that was installed', () => {
  const art = appArtifact(write(tmp(), 'base.apk', 'a'));
  const path = '/data/app/~~x==/com.app-y==/base.apk';
  verifyInstalled(phone, 'com.app', art, adb([path], () => SHA_OF_A));
  assert.throws(() => verifyInstalled(phone, 'com.app', art, adb([path], () => 'other')), /'com\.app' on Pixel 8 is another build/);
  assert.throws(() => verifyInstalled(phone, 'com.app', art, adb([], () => SHA_OF_A)), /'com\.app' on Pixel 8 is not installed/);
});

test('verifyInstalled: a device lost while checking is tried again, and never reported as a missing app', () => {
  const path = '/data/app/com.app/base.apk';
  const art = { platform: 'android' as const, paths: [write(tmp(), 'base.apk', 'a')] };
  const fault = 'adb: device offline';
  /** The adb fake above, except that the first `drops` reads lose the device. */
  const dropping = (drops: number) => {
    const healthy = adb([path], () => SHA_OF_A);
    const waits: number[] = [];
    const exec = (cmd: string, args: string[], timeoutMs?: number) => {
      if (args.includes('wait-for-device')) {
        waits.push(timeoutMs ?? Infinity);
        return { status: 0, stdout: '', stderr: '' };
      }
      return drops-- > 0 ? { status: 1, stdout: '', stderr: fault } : healthy(cmd, args);
    };
    return { exec, waits };
  };
  const once = dropping(1);
  verifyInstalled(phone, 'com.app', art, once.exec);
  assert.deepEqual(once.waits, [60_000], 'waits for the device, but not forever');
  verifyInstalled(phone, 'com.app', art, dropping(2).exec);
  assert.throws(() => verifyInstalled(phone, 'com.app', art, dropping(3).exec), /reading the installed app failed[\s\S]*device offline/);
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

test('appSource: builds from a package are named by what they were built from, and the same app is still noticed', () => {
  const { root } = project();
  write(root, 'same.apk', 'a');
  const builtFrom = { base: { ref: 'main', sha: 'aaa' }, head: { ref: 'feature', sha: 'bbb', dirty: true } };
  const source = appSource(root, { base: 'base.apk', head: 'same.apk', builtFrom }, root);
  assert.deepEqual([source.base, source.head], [builtFrom.base, builtFrom.head]);
  assert.match(source.warnings[0], /same app/);
});

test('findBuiltApk: the newest APK of this app that Gradle recorded, for arm64 when there is one per ABI', () => {
  const root = tmp();
  const output = (dir: string, applicationId: string, elements: object[]) => write(root, `${dir}/output-metadata.json`, JSON.stringify({ applicationId, elements }));
  assert.throws(() => findBuiltApk(root, 'com.app'), /left no APK of com\.app/);
  output('lib/build/outputs/apk/release', 'com.other', [{ outputFile: 'other.apk' }]);
  write(root, 'lib/build/outputs/apk/release/other.apk', 'x');
  output('app/build/outputs/apk/free/release', 'com.app', [{ outputFile: 'x86.apk', filters: [{ filterType: 'ABI', value: 'x86_64' }] }, { outputFile: 'arm.apk', filters: [{ filterType: 'ABI', value: 'arm64-v8a' }] }]);
  write(root, 'app/build/outputs/apk/free/release/x86.apk', 'x');
  assert.throws(() => findBuiltApk(root, 'com.app'), /left no APK/, 'a recorded APK that is gone does not count');
  const arm = write(root, 'app/build/outputs/apk/free/release/arm.apk', 'a');
  assert.equal(findBuiltApk(root, 'com.app'), arm);
  output('app/build/outputs/apk/release', 'com.app', [{ outputFile: 'app-release-unsigned.apk', filters: [] }]);
  const unsigned = write(root, 'app/build/outputs/apk/release/app-release-unsigned.apk', 'u');
  utimesSync(arm, 1, 1);
  assert.throws(() => findBuiltApk(root, 'com.app'), (e: Error) => e.message.includes(unsigned) && /signingConfig/.test(e.message));
});

test('baseBuildDirs: one cached base build per commit, contracts, perfkit-cli build, platform and device', () => {
  const root = tmp();
  const tool = tmp();
  write(root, 'performance/feed.perf.ts', 'v1');
  write(tool, 'cli.js', 'v1');
  const dirs = (onDevice = false) => baseBuildDirs('/cache', root, 'android', onDevice, tool);
  const sha = 'abcdef0123456789';
  // what --cache-head files the head under is what a later compare with that commit as its base looks for
  assert.equal(dirs()(sha), dirs()(sha));
  assert.match(dirs()(sha), /^\/cache\/artifacts\/abcdef012-[0-9a-f]{12}-[0-9a-f]{12}-android-any$/);
  assert.notEqual(dirs()('0123456789abcdef'), dirs()(sha));
  assert.notEqual(dirs(true)(sha), dirs()(sha));
  const before = dirs()(sha);
  write(root, 'performance/feed.perf.ts', 'v2');
  assert.notEqual(dirs()(sha), before, 'other contracts');
  write(root, 'performance/feed.perf.ts', 'v1');
  write(tool, 'cli.js', 'v2');
  assert.notEqual(dirs()(sha), before, 'another perfkit-cli');
});

test('cacheHeadAsBase: a clean working tree is its commit, and its build is cached; a changed one is not', () => {
  const root = tmp();
  const apk = write(root, 'build/head.apk', 'head');
  const head = { ref: 'main', sha: 'abcdef0123456789', dirty: false };
  const dir = join(root, 'cache', 'abcdef012-any');
  assert.deepEqual(cacheHeadAsBase(head, { platform: 'android', paths: [apk] }, dir), { platform: 'android', paths: [join(dir, 'head.apk')] });
  assert.equal(readFileSync(join(dir, 'head.apk'), 'utf8'), 'head');

  const other = join(root, 'cache', 'dirty');
  assert.equal(cacheHeadAsBase({ ...head, dirty: true }, { platform: 'android', paths: [apk] }, other), undefined);
  assert.equal(existsSync(other), false);
});
