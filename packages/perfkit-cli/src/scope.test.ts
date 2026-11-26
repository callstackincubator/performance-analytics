import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { after, beforeEach, test } from 'node:test';
import { collected } from './collect.ts';
import { fixtureName, GENERATED_DIR, prepareMock } from './fixtures.ts';
import { mock } from './mock.ts';
import { perf } from './perf.ts';
import { callerFile, Scopes, scopes } from './scope.ts';

process.env.PERF_COLLECT_ONLY = '1'; // perf() records instead of registering with e2e

beforeEach(() => {
  scopes.reset();
  collected.length = 0;
});

const body = async () => {};
const users = (items: number) => mock.generate('User', { items, seed: 1 });
const got = (title: string) => collected.find((c) => c.title === title)!;
const items = (title: string, route = 'GET /users') => (got(title).mocks[route] as { options: { items: number } }).options.items;

test('callerFile is this file, not perf.ts or scope.ts', () => {
  assert.equal(callerFile(), fileURLToPath(import.meta.url));
});

test('file-level calls apply to the tests registered after them', () => {
  perf.mock('GET /users', users(10));
  perf('before-iterations', body);
  perf.iterations({ warmup: 2, measured: 7 });
  perf.budget('fullDisplay', { p95: 900 });
  perf.timeout(5000);
  perf('after', body);
  assert.deepEqual(Object.keys(got('after').mocks), ['GET /users']);
  assert.equal(items('after'), 10);
  assert.equal(items('before-iterations'), 10);
});

test('describe inherits from the file scope; inner overrides per route, per metric, iterations replaced', () => {
  perf.mock('GET /users', users(10));
  perf.mock('GET /posts', mock.describe('some posts'));
  perf.iterations({ warmup: 1, measured: 5 });
  perf.budget('fullDisplay', { p95: 900 });
  perf.budget('cpu', { p95: 50 });
  perf.describe('group', () => {
    perf.mock('GET /users', users(99)); // overrides the route only
    perf.iterations({ warmup: 0, measured: 2 });
    perf.budget('fullDisplay', { p50: 100 }); // replaces that metric's entry, leaves cpu
    perf('inside', body);
    perf.describe('nested', () => {
      perf.budget('memory', { p95: 300 });
      perf('deep', body);
    });
    perf('inside-again', body); // nested scope is gone
  });
  perf('outside', body);

  const resolve = (title: string) => scopes.resolve(callerFile(), title); // fresh chain at file level
  assert.equal(items('group › inside'), 99);
  assert.deepEqual(Object.keys(got('group › inside').mocks).sort(), ['GET /posts', 'GET /users']);
  assert.equal(items('outside'), 10); // describe overrides did not leak out
  assert.equal(items('group › nested › deep'), 99); // nested inherits the describe
  assert.deepEqual(collected.map((c) => c.title), ['group › inside', 'group › nested › deep', 'group › inside-again', 'outside']);

  // resolved config (what the run uses), taken the way perf() does
  scopes.reset();
  perf.iterations({ warmup: 1, measured: 5 });
  perf.budget('fullDisplay', { p95: 900 });
  perf.budget('cpu', { p95: 50 });
  let inner!: ReturnType<typeof resolve>;
  let outer!: ReturnType<typeof resolve>;
  perf.describe('g', () => {
    perf.iterations({ warmup: 0, measured: 2 });
    perf.budget('fullDisplay', { p50: 100 });
    inner = resolve('t');
  });
  outer = resolve('t');
  assert.deepEqual(inner.iterations, { warmup: 0, measured: 2 });
  assert.deepEqual(inner.budgets, { fullDisplay: { p50: 100 }, cpu: { p95: 50 } });
  assert.deepEqual(outer.iterations, { warmup: 1, measured: 5 });
  assert.deepEqual(outer.budgets, { fullDisplay: { p95: 900 }, cpu: { p95: 50 } });
  assert.equal(inner.title, 'g › t');
  assert.equal(inner.leaf, 't');
});

test('the deprecated options object still works and overrides the scopes for its test', () => {
  perf.mock('GET /users', users(10));
  perf('legacy', { data: { 'GET /users': users(3) }, iterations: { warmup: 0, measured: 1 } }, body);
  perf('scoped', body);
  assert.equal(items('legacy'), 3);
  assert.equal(items('scoped'), 10);
});

test('config calls validate their arguments', () => {
  assert.throws(() => perf.mock('/users' as never, users(1)), /METHOD \[origin\]\/path/);
  assert.throws(() => perf.mock('GET /users', {} as never), /mock\.generate/);
  assert.throws(() => perf.iterations({ warmup: 0, measured: 0 }), /measured/);
  assert.throws(() => perf.budget('nope' as never, { p95: 1 }), /metric must be one of/);
  assert.throws(() => perf.budget('cpu', {}), /at least one/);
  assert.throws(() => perf.timeout(-1), /positive/);
  assert.throws(() => perf.describe('async', (async () => {}) as never), /synchronous/);
  assert.throws(() => perf('no body' as never, undefined as never), /expected a test body/);
});

test('config calls throw while a test is running, and work again after', () => {
  scopes.begin(); // what the test wrapper does around the body
  for (const call of [
    () => perf.mock('GET /users', users(1)),
    () => perf.iterations({ warmup: 1, measured: 1 }),
    () => perf.budget('cpu', { p95: 1 }),
    () => perf.timeout(1000),
    () => perf.describe('late', () => {}),
  ]) {
    assert.throws(call, /while a perf test is running.*never inside a test body/s);
  }
  scopes.end();
  assert.doesNotThrow(() => perf.timeout(1000));
});

// ---- static `perfkit-cli mocks`: import only, no device, bodies never run ----

const roots: string[] = [];
after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

test('perfkit-cli mocks resolves per-test mocks from the scope chain by importing the file only', () => {
  const root = mkdtempSync(join(tmpdir(), 'perf-static-'));
  roots.push(root);
  const write = (f: string, c: string) => (mkdirSync(join(root, f, '..'), { recursive: true }), writeFileSync(join(root, f), c));
  write('e2e.config.ts', 'export default {};\n');
  write('src/api/types.ts', 'export type User = { id: number; name: string };\n');
  const pkg = fileURLToPath(new URL('./index.ts', import.meta.url));
  write(
    'performance/a.perf.ts',
    `import { mock, perf } from ${JSON.stringify(pkg)};
import { writeFileSync } from 'node:fs';
const ran = () => writeFileSync(${JSON.stringify(join(root, 'body-ran'))}, 'x');
perf.mock('GET /users', mock.generate('User', { items: 3, seed: 1 }));
perf.describe('group', () => {
  perf.mock('GET /users', mock.generate('User', { items: 5, seed: 1 }));
  perf('inner', async () => ran());
});
perf('outer', async () => ran());
`,
  );
  // pre-generated fixtures (so no model is called): same name + hash `perfkit-cli mocks` computes
  const spec = (n: number) => mock.generate('User', { items: n, seed: 1 });
  for (const n of [3, 5]) {
    const { hash, input } = prepareMock('GET /users', spec(n), root);
    const data = Array.from({ length: n }, (_, i) => ({ id: i, name: `u${i}` }));
    write(join(GENERATED_DIR, fixtureName('GET /users', input, hash)), JSON.stringify({ meta: { route: 'GET /users', hash }, generator: '', data }));
  }
  const cli = fileURLToPath(new URL('./cli.ts', import.meta.url));
  const r = spawnSync(process.execPath, [cli, 'mocks'], { cwd: root, encoding: 'utf8', env: { ...process.env, PERF_COLLECT_ONLY: '' } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /reused\s+group › inner · GET \/users .*\(5 items/);
  assert.match(r.stdout, /reused\s+outer · GET \/users .*\(3 items/);
  assert.equal(existsSync(join(root, 'body-ran')), false, 'test bodies must not run');
});

test('perf.device: inner scope replaces outer, tests outside keep none, invalid names throw', () => {
  perf.device('iPhone 17 Pro');
  perf.describe('small', () => {
    perf.device('  iPhone SE  ');
    perf('inner', body);
  });
  perf('outer', body);
  assert.equal(got('small › inner').device, 'iPhone SE');
  assert.equal(got('outer').device, 'iPhone 17 Pro');
  scopes.reset();
  perf('none', body);
  assert.equal(got('none').device, undefined);
  for (const bad of ['', '   ', 42, undefined, null]) assert.throws(() => perf.device(bad as never), /perf\.device\(name\)/);
  scopes.begin();
  assert.throws(() => perf.device('x'), /while a perf test is running/);
  scopes.end();
});

test('perf.display: merges per key through the scopes, validates names, throws inside a running test', () => {
  const file = '/p/a.perf.ts';
  const s = new Scopes();
  s.display({ initial: 'home.fcp' }, file);
  s.describe('posts', () => s.display({ full: ' posts.lcp ' }, file), file);
  assert.deepEqual(s.resolve(file, 'outer').display, { initial: 'home.fcp' });
  const inner = new Scopes();
  inner.display({ initial: 'home.fcp' }, file);
  let resolved: ReturnType<Scopes['resolve']> | undefined;
  inner.describe('posts', () => { inner.display({ full: ' posts.lcp ' }, file); resolved = inner.resolve(file, 'inner'); }, file);
  assert.deepEqual(resolved?.display, { initial: 'home.fcp', full: 'posts.lcp' });
  assert.equal(new Scopes().resolve(file, 'none').display, undefined);
  for (const bad of [{}, { full: '' }, { full: 3 }, { other: 'x' }, undefined]) assert.throws(() => s.display(bad as never, file), /perf\.display\(/);
  s.begin();
  assert.throws(() => s.display({ full: 'x' }, file), /while a perf test is running/);
  s.end();
});
