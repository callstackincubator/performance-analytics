import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { parsePackArgs, parsePackedArgs } from './args.ts';
import { loadMock, prepareMock, fixtureName, GENERATED_DIR } from './fixtures.ts';
import { mocksProblem, readManifest, type ContractTest } from './manifest.ts';
import { mock } from './mock.ts';
import { PACK_FILE, stagePackage, type PackInfo } from './pack.ts';
import { errorOutcome, exitCodeOf, readPackInfo } from './pack-run.ts';

const users = mock.generate('User', { items: 2 });
const contract: ContractTest = { title: 'user list', file: 'users.perf.ts', mocks: { '/users': users } };

/** A project with one mocked contract and a secret the package must not carry. */
function project(type?: string): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'pack-')));
  const write = (file: string, text: string) => {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  };
  write('package.json', JSON.stringify({ name: 'app', ...(type ? { type } : {}) }));
  write('e2e.config.ts', `import { mobile } from '@e2e-dev/mobile';`);
  write('performance/users.perf.ts', `import { perf } from 'perfkit-cli';`);
  write('performance/other.perf.ts', `import { perf } from 'perfkit-cli';`);
  write('performance/generated/stale.mock.json', '{}');
  write('src/api/user.ts', 'export type User = { id: number };\nexport const KEY = "secret";');
  for (const [name, version] of [['e2e', '0.26.0'], ['@e2e-dev/core', '0.26.0'], ['@e2e-dev/mobile', '0.13.0']]) write(`node_modules/${name}/package.json`, JSON.stringify({ version }));
  const { input, hash } = prepareMock('/users', users, root);
  write(join(GENERATED_DIR, fixtureName('/users', input, hash)), JSON.stringify({ meta: { route: '/users', hash }, generator: '', data: [{ id: 1 }, { id: 2 }] }));
  write('base.apk', 'base');
  write('head.apk', 'head');
  return root;
}

const info: PackInfo = { schema: 1, kind: 'compare', platform: 'android', appId: 'com.app', perfkitCli: '0', base: { ref: 'main', sha: 'a' }, head: { ref: 'feature', sha: 'b' }, tests: ['user list'] };

async function stage(root: string) {
  const dir = mkdtempSync(join(tmpdir(), 'staged-'));
  const commands: string[][] = [];
  const apps = { base: { platform: 'android' as const, paths: [join(root, 'base.apk')] }, head: { platform: 'android' as const, paths: [join(root, 'head.apk')] } };
  await stagePackage({ root, info, contracts: [contract], apps, dir }, (cmd, args) => void commands.push([cmd, ...args]));
  return { dir, commands };
}

test('a package holds the chosen contracts, their mocks, both apps and perfkit-cli, and none of the app’s source', async () => {
  const root = project();
  const { dir, commands } = await stage(root);
  const files = (readdirSync(dir, { recursive: true, withFileTypes: true })).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name).slice(dir.length + 1)).filter((f) => !f.startsWith('perfkit-cli/')).sort();
  assert.deepEqual(files, ['.npmrc', '.perf/build-manifest.json', '.perf/pack.json', '.perf/packed-mocks.json', 'apps/base.apk', 'apps/head.apk', 'e2e.config.ts', 'package.json', 'performance/generated/users.user.' + prepareMock('/users', users, root).hash.slice(0, 8) + '.mock.json', 'performance/users.perf.ts'].sort());
  assert.equal(readFileSync(join(dir, 'apps/head.apk'), 'utf8'), 'head');
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  assert.deepEqual(pkg.dependencies, { '@e2e-dev/core': '0.26.0', '@e2e-dev/mobile': '0.13.0', e2e: '0.26.0', 'perfkit-cli': 'file:perfkit-cli' });
  assert.equal(pkg.scripts.start, 'perfkit-cli packed');
  assert.equal('type' in pkg, false);
  assert.deepEqual(commands.map(([cmd, sub]) => [cmd, sub]), [['npm', 'install']]);
  assert.deepEqual(readPackInfo(dir), info);
});

test('in a package, mocks are checked and loaded without the types they were made from', async () => {
  const { dir } = await stage(project());
  assert.equal(mocksProblem(dir, [contract], readManifest(dir)), undefined);
  assert.equal(loadMock('/users', users, dir).items, 2);
  assert.throws(() => loadMock('/users', mock.generate('User', { items: 3 }), dir), /not in this test package: pack it again/);
});

test('the package reads the project’s .ts files as the project does', async () => {
  const { dir } = await stage(project('module'));
  assert.equal(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).type, 'module');
});

test('a missing fixture is refused when packing, not on the other machine', async () => {
  const root = project();
  rmSync(join(root, GENERATED_DIR), { recursive: true });
  await assert.rejects(stage(root), /Fixture for \/users is missing/);
});

test('readPackInfo: a directory that is no package says so', () => {
  assert.throws(() => readPackInfo(tmpdir()), /is not a test package/);
  assert.equal(existsSync(join(tmpdir(), PACK_FILE)), false);
});

test('pack and packed arguments', () => {
  const defaults = { platform: 'android', filters: [], base: undefined, apps: undefined, rebuild: false, cleanup: false, cacheHead: false, smoke: false, out: undefined };
  assert.deepEqual(parsePackArgs([]), defaults);
  assert.deepEqual(parsePackArgs(['users', '--base', 'main', '--out=dist dir']), { ...defaults, filters: ['users'], base: 'main', out: 'dist dir' });
  assert.deepEqual(parsePackArgs(['--base-app', 'a.apk', '--head-app', 'b.apk', '--out', 'o']), { ...defaults, apps: { base: 'a.apk', head: 'b.apk' }, out: 'o' });
  assert.deepEqual(parsePackArgs(['--smoke']), { ...defaults, smoke: true });
  assert.deepEqual(parsePackArgs(['--cache-head']), { ...defaults, cacheHead: true });
  for (const [argv, problem] of [[['--out'], /--out needs a value/], [['--out='], /--out needs a value/], [['ios'], /only Android/], [['--smoke', '--base', 'x'], /--smoke packs the last build alone/], [['--smoke', '--cache-head'], /--smoke packs the last build alone/], [['--device', 'x'], /unknown option --device/], [['--base-app', 'a.apk'], /needs --head-app/]] as const) assert.match(String(parsePackArgs([...argv])), problem);

  assert.deepEqual(parsePackedArgs(['--device', 'SERIAL', '--out', 'logs']), { device: 'SERIAL', out: 'logs' });
  for (const [argv, problem] of [[['--out', 'x'], /pass --device/], [['--device', 'x'], /pass --out/], [['--device', '--out', 'x'], /--device needs a value/], [['--device', 'x', '--out', 'y', 'z'], /unknown option z/]] as const) assert.match(String(parsePackedArgs([...argv])), problem);
});

test('exit codes are those of compare', () => {
  assert.deepEqual((['ok', 'regression', 'error'] as const).map((outcome) => exitCodeOf({ outcome })), [0, 1, 2]);
});

test('a lost connection to the device is told apart from a failure of the app', () => {
  const install = (output: string) => new Error(`installing the apk failed: adb -s 3A11 install-multiple -r -d base.apk\n${output}`);
  for (const output of [
    "adb.orig: protocol fault (couldn't read status): Connection reset by peer",
    'adb: device offline',
    'error: device offline',
    "adb: device '3A11' not found",
    'adb: no devices/emulators found',
    'error: closed',
  ]) assert.deepEqual(errorOutcome(install(output)), { outcome: 'error', error: install(output).message, cause: 'device' }, output);
  for (const output of ['adb: failed to install base.apk: Failure [INSTALL_FAILED_UPDATE_INCOMPATIBLE]', 'Connection reset by peer while the app fetched the feed', 'the head launch #1 failed 2 times'])
    assert.deepEqual(errorOutcome(install(output)), { outcome: 'error', error: install(output).message }, output);
  assert.deepEqual(errorOutcome('not an Error'), { outcome: 'error', error: 'not an Error' });
});
