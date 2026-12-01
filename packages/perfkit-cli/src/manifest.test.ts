import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { parseBuildArgs } from './args.ts';
import { validatePerfConfig } from './build.ts';
import { GENERATED_DIR, fixtureName, loadMock, prepareMock, type FixtureFile } from './fixtures.ts';
import { checkManifest, MANIFEST_FILE, mocksHash, mocksProblem, readManifest, selectedTests, syncMocks, unbundledProblem, writeManifest } from './manifest.ts';
import { mock } from './mock.ts';

const roots: string[] = [];
after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));
function project(type = 'export type User = { id: number; name: string };\n'): string {
  const root = mkdtempSync(join(tmpdir(), 'perf-manifest-'));
  roots.push(root);
  mkdirSync(join(root, 'src/api'), { recursive: true });
  writeFileSync(join(root, 'e2e.config.ts'), 'export default {};\n');
  writeFileSync(join(root, 'src/api/types.ts'), type);
  writeFileSync(join(root, 'src/api/client.ts'), 'export const API = "https://x.test";\n');
  return root;
}
const spec = () => mock.generate('User', { items: 3 });
const writeFixture = (root: string, route: string, s = spec()) => {
  const p = prepareMock(route, s, root);
  const fx: FixtureFile = {
    meta: { route, kind: 'generate', hash: p.hash, input: p.input, options: s.options as Record<string, unknown>, model: 't', generatedAt: '', items: 3, contextFiles: [] },
    generator: '(i)=>({id:i,name:"a"})',
    data: [{ id: 0 }, { id: 1 }, { id: 2 }],
  };
  mkdirSync(join(root, GENERATED_DIR), { recursive: true });
  writeFileSync(join(root, GENERATED_DIR, fixtureName(route, p.input, p.hash)), JSON.stringify(fx));
};
const ROUTE = 'GET /users';

test('manifest write/read round trip', () => {
  const root = project();
  assert.equal(readManifest(root), undefined);
  const abs = writeManifest(root, [{ id: 'a › b', file: 'a.perf.ts', mocksHash: 'h1' }], new Date(0));
  assert.ok(abs.endsWith(MANIFEST_FILE) && existsSync(abs));
  const m = readManifest(root)!;
  assert.equal(m.version, 1);
  assert.deepEqual(m.tests, [{ id: 'a › b', file: 'a.perf.ts', mocksHash: 'h1' }]);
});

test('checkManifest: missing test, hash mismatch, match', () => {
  const root = project();
  assert.match(checkManifest(root, 'xyz', 'h')!, /^xyz isn't in the perf build\. Run perfkit-cli build <test> \(or with no filter\)\.$/);
  writeManifest(root, [{ id: 'xyz', mocksHash: 'h' }]);
  assert.equal(checkManifest(root, 'xyz', 'h'), undefined);
  assert.equal(checkManifest(root, 'xyz', 'other'), 'Mocks (or the network policy) for xyz changed since the last build. Run perfkit-cli build.');
  assert.match(checkManifest(root, 'abc', 'h')!, /abc isn't in the perf build/);
});

test('mocksHash: passthrough changes the hash (the build must be redone), block leaves it as it was', () => {
  const root = project();
  const base = mocksHash({ [ROUTE]: spec() }, root);
  assert.equal(mocksHash({ [ROUTE]: spec() }, root, 'block'), base);
  assert.notEqual(mocksHash({ [ROUTE]: spec() }, root, 'passthrough'), base);
});

test('mocksHash changes with the type, not with comments or route order', () => {
  const root = project();
  const a = mocksHash({ [ROUTE]: spec(), 'GET /b': spec() }, root);
  assert.equal(mocksHash({ 'GET /b': spec(), [ROUTE]: spec() }, root), a);
  writeFileSync(join(root, 'src/api/types.ts'), '/** doc */\nexport type User = { id: number; name: string };\n');
  assert.equal(mocksHash({ [ROUTE]: spec(), 'GET /b': spec() }, root), a);
  writeFileSync(join(root, 'src/api/types.ts'), 'export type User = { id: number; name: string; age: number };\n');
  assert.notEqual(mocksHash({ [ROUTE]: spec(), 'GET /b': spec() }, root), a);
});

test('syncMocks reuses a matching fixture without generating', async () => {
  const root = project();
  writeFixture(root, ROUTE);
  const calls: string[] = [];
  const out = await syncMocks(root, [{ title: 't1', mocks: { [ROUTE]: spec() }, file: 'a.perf.ts' }], {
    autoGenerate: false,
    generate: (async (r: string) => void calls.push(r)) as never,
  });
  assert.deepEqual(calls, []);
  assert.deepEqual(out, [{ id: 't1', file: 'a.perf.ts', mocksHash: mocksHash({ [ROUTE]: spec() }, root) }]);
});

test('syncMocks autoGenerate true: warns and regenerates the changed fixture once', async () => {
  const root = project();
  writeFixture(root, ROUTE);
  writeFileSync(join(root, 'src/api/types.ts'), 'export type User = { id: number; name: string; age: number };\n');
  const calls: string[] = [];
  const warnings: string[] = [];
  await syncMocks(
    root,
    [
      { title: 't1', mocks: { [ROUTE]: spec() } },
      { title: 't2', mocks: { [ROUTE]: spec() } },
    ],
    { autoGenerate: true, warn: (m) => warnings.push(m), generate: (async (r: string, _s: unknown, _root: string, owner: string) => void calls.push(`${r}@${owner}`)) as never },
  );
  assert.deepEqual(calls, [`${ROUTE}@t1`]);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /t1 · GET \/users/);
});

test('syncMocks hands the generator every project test\'s fixtures as in use, not just the filtered ones', async () => {
  const root = project();
  const other = mock.generate('User', { items: 9, seed: 1 });
  let inUse: ReadonlySet<string> | undefined;
  const picked = { title: 'posts', mocks: { [ROUTE]: spec() } };
  await syncMocks(root, [picked], {
    autoGenerate: true,
    warn: () => {},
    allTests: [picked, { title: 'comments', mocks: { [ROUTE]: other } }],
    generate: (async (_r: string, _s: unknown, _root: string, _o: string, _p: unknown, used: ReadonlySet<string>) => void (inUse = used)) as never,
  });
  assert.ok(inUse?.has(`${ROUTE}\0${prepareMock(ROUTE, other, root).hash}`));
});

test('syncMocks autoGenerate false: fails naming perfkit-cli mocks and generates nothing', async () => {
  const root = project();
  const calls: string[] = [];
  await assert.rejects(
    syncMocks(root, [{ title: 't1', mocks: { [ROUTE]: spec() } }], { autoGenerate: false, generate: (async () => void calls.push('x')) as never }),
    /t1 · GET \/users[\s\S]*perfkit-cli mocks/,
  );
  assert.deepEqual(calls, []);
});

test('loadMock reads the built fixture and never generates', () => {
  const root = project();
  assert.throws(() => loadMock(ROUTE, spec(), root), /missing.*perfkit-cli build/);
  writeFixture(root, ROUTE);
  assert.equal(loadMock(ROUTE, spec(), root).items, 3);
});

test('config mocks.autoGenerate validation; build args split filters from build args', () => {
  assert.deepEqual(validatePerfConfig({ mocks: { autoGenerate: false } }), { mocks: { autoGenerate: false } });
  assert.throws(() => validatePerfConfig({ mocks: { autoGenerate: 'no' } }), /mocks\.autoGenerate must be/);
  assert.throws(() => validatePerfConfig({ mocks: { x: 1 } }), /unknown key "mocks\.x"/);
  const a = parseBuildArgs(['user-list.perf.ts', 'Checkout', '--device', 'iPhone 17', '--', '--variant', 'x']);
  assert.ok(typeof a !== 'string');
  assert.deepEqual(a.filters, ['user-list.perf.ts', 'Checkout']);
  assert.deepEqual(a.rest, ['--variant', 'x']);
  assert.equal(a.device, 'iPhone 17');
});

test('manifest records the build filter', () => {
  const root = project();
  writeManifest(root, [{ id: 'a', mocksHash: 'h' }], new Date(0), ['home', 'start']);
  assert.deepEqual(readManifest(root)!.filters, ['home', 'start']);
  writeManifest(root, [{ id: 'a', mocksHash: 'h' }]);
  assert.deepEqual(readManifest(root)!.filters, []);
});

test('unbundledProblem: lists the missing tests, the build filter and the rebuild command; nothing missing is fine', () => {
  const m = { version: 1 as const, builtAt: '', tests: [{ id: 'home', mocksHash: 'h' }], filters: ['home'] };
  assert.equal(unbundledProblem(['home'], m), undefined);
  assert.equal(unbundledProblem([], undefined), undefined);
  const msg = unbundledProblem(['home', 'albums › open', 'start'], m)!;
  assert.match(msg, /2 selected tests are not in the app's mock bundle/);
  assert.match(msg, /- albums › open\n {2}- start/);
  assert.doesNotMatch(msg, /- home/);
  assert.match(msg, /built with the filter: home/);
  assert.match(msg, /perfkit-cli build <ios\|android>/);
});

test('unbundledProblem: no filter recorded, and no manifest at all', () => {
  const m = { version: 1 as const, builtAt: '', tests: [], filters: [] };
  assert.match(unbundledProblem(['a'], m)!, /1 selected test is not.*built with no filter/s);
  assert.match(unbundledProblem(['a'], undefined)!, /no perf build/);
});

test('selectedTests: matches `e2e list` lines by file and full title, not by prefix', () => {
  const all = [
    { title: 'App start', mocks: {}, file: 'start.perf.ts' },
    { title: 'App start extended', mocks: {}, file: 'start.perf.ts' },
    { title: 'home › list', mocks: {}, file: 'home.perf.ts' },
    { title: 'other', mocks: {}, file: 'other.perf.ts' },
  ];
  const out = 'performance/start.perf.ts › App start extended [ios] #perf\nperformance/home.perf.ts › home › list [ios] #perf\n';
  assert.deepEqual(selectedTests(out, all).map((t) => t.title), ['App start extended', 'home › list']);
});

test('selectedTests: ignores the `run i/n` describe that perf.runs(n) adds', () => {
  const all = [
    { title: 'posts › posts screen', mocks: {}, file: 'posts.perf.ts', device: 'iPhone 17 Pro Max' },
    { title: 'App start', mocks: {}, file: 'start.perf.ts' },
    { title: 'other', mocks: {}, file: 'other.perf.ts' },
  ];
  const out = [
    'performance/posts.perf.ts › posts › run 1/2 › posts screen [ios] #perf',
    'performance/posts.perf.ts › posts › run 2/2 › posts screen [ios] #perf',
    'performance/start.perf.ts › run 1/3 › App start [android] #perf',
  ].join('\n');
  assert.deepEqual(selectedTests(out, all).map((t) => t.title), ['posts › posts screen', 'App start']);
});

test('mocksProblem: flags a test with no current fixture; fine once the fixture exists', () => {
  const root = project();
  const t = { title: 'home', mocks: { 'GET /users': spec() } };
  assert.match(mocksProblem(root, [t], undefined)!, /1 selected test has no up-to-date mocks[\s\S]*home: no current fixture for GET \/users/);
  writeFixture(root, 'GET /users');
  assert.equal(mocksProblem(root, [t], undefined), undefined);
  assert.match(mocksProblem(root, [t], { version: 1, builtAt: '', tests: [{ id: 'home', mocksHash: 'old' }] })!, /mocks changed since the last build/);
});

test('mocksProblem: a network policy change is a rebuild, never "no up-to-date mocks"', () => {
  const root = project();
  writeFixture(root, 'GET /users');
  const mocks = { 'GET /users': spec() };
  for (const [was, now] of [['passthrough', 'block'], ['block', 'passthrough']] as const) {
    const manifest = { version: 1 as const, builtAt: '', tests: [{ id: 'home', mocksHash: mocksHash(mocks, root, was) }] };
    const msg = mocksProblem(root, [{ title: 'home', mocks, unmocked: now }], manifest)!;
    assert.match(msg, /perf\.network\(\{ unmocked \}\) changed[\s\S]*home[\s\S]*Rebuild/);
    assert.doesNotMatch(msg, /no up-to-date mocks|perfkit-cli mocks|mocks changed/);
  }
  // same policy: nothing to report; a policy flip together with a mock change is still a mocks problem
  const same = { version: 1 as const, builtAt: '', tests: [{ id: 'home', mocksHash: mocksHash(mocks, root, 'passthrough') }] };
  assert.equal(mocksProblem(root, [{ title: 'home', mocks, unmocked: 'passthrough' }], same), undefined);
  const edited = { version: 1 as const, builtAt: '', tests: [{ id: 'home', mocksHash: 'old' }] };
  assert.match(mocksProblem(root, [{ title: 'home', mocks, unmocked: 'block' }], edited)!, /home: mocks changed since the last build/);
});
