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

test('perf.network: inner scope replaces outer, default is unset, invalid values throw, collected for the bundle', () => {
  perf('plain', body);
  perf.network({ unmocked: 'passthrough' });
  perf('file level', body);
  perf.describe('strict', () => {
    perf.network({ unmocked: 'block' });
    perf('inner block', body);
  });
  perf.describe('inherits', () => {
    perf('inner inherits', body);
  });
  assert.equal(got('plain').unmocked, undefined);
  assert.equal(got('file level').unmocked, 'passthrough');
  assert.equal(got('strict › inner block').unmocked, 'block');
  assert.equal(got('inherits › inner inherits').unmocked, 'passthrough');
  assert.throws(() => perf.network({ unmocked: 'warn' as never }), /'block'.*'passthrough'/);
  assert.throws(() => perf.network({} as never), /unmocked is/);
  assert.throws(() => perf.network({ unmocked: 'block', other: 1 } as never), /unmocked is/);
  scopes.begin();
  assert.throws(() => perf.network({ unmocked: 'block' }), /while a perf test is running/);
  scopes.end();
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

test('perf.device: inner scope replaces outer per platform, tests outside keep none, old forms throw', () => {
  perf.device({ ios: { name: 'iPhone 17 Pro', kind: 'simulator' } });
  perf.describe('small', () => {
    perf.device({ ios: { name: '  iPhone SE  ', kind: 'simulator' }, android: { name: 'Pixel 8', kind: 'device' } });
    perf('inner', body);
  });
  perf('outer', body);
  assert.deepEqual(got('small › inner').devices, { ios: { name: 'iPhone SE', kind: 'simulator' }, android: { name: 'Pixel 8', kind: 'device' } });
  assert.deepEqual(got('outer').devices, { ios: { name: 'iPhone 17 Pro', kind: 'simulator' } });
  scopes.reset();
  perf('none', body);
  assert.equal(got('none').devices, undefined);
  assert.throws(() => perf.device('iPhone 17 Pro' as never), (e: Error) => e.message === "perf.device('iPhone 17 Pro') is no longer supported: use perf.device({ ios: { name: 'iPhone 17 Pro', kind: 'simulator' } })");
  assert.throws(() => perf.device({ name: 'Pixel 8', kind: 'device' } as never), /no longer supported: use perf.device\(\{ android: \{ name: 'Pixel 8', kind: 'device' \} \}\)/);
  assert.throws(() => perf.device({ ios: 'iPhone 16' } as never), /no longer supported/);
  scopes.begin();
  assert.throws(() => perf.device({ ios: { name: 'x', kind: 'simulator' } }), /while a perf test is running/);
  scopes.end();
});

test('perf.device: one object per platform, inner wins per platform, invalid values throw', () => {
  const file = '/p/a.perf.ts';
  const s = new Scopes();
  s.device({ ios: { name: ' iPhone 16 ', kind: 'simulator' }, android: { name: 'Pixel 8', kind: 'device', os: 'Android 15' } }, file);
  let r: ReturnType<Scopes['resolve']> | undefined;
  s.describe('only ios', () => { s.device({ ios: { name: 'iPhone SE', kind: 'device' } }, file); r = s.resolve(file, 't'); }, file);
  assert.deepEqual(r?.byPlatform.ios.device, { name: 'iPhone SE', kind: 'device' });
  assert.deepEqual(r?.byPlatform.android.device, { name: 'Pixel 8', kind: 'device', os: 'Android 15' });
  const o = s.resolve(file, 'outer');
  assert.deepEqual([o.byPlatform.ios.device, o.byPlatform.android.device], [{ name: 'iPhone 16', kind: 'simulator' }, { name: 'Pixel 8', kind: 'device', os: 'Android 15' }]);
  for (const bad of [{}, { ios: '' }, { ios: 3 }, { windows: 'x' }, { ios: { name: 'a' } }, { android: { name: 'a', kind: 'simulator' } }]) assert.throws(() => s.device(bad as never, file), /perf\.device/);
});

test('perf.budget: { ios, android } behaves like perf.platform, merges per scope and over a shared budget', () => {
  const file = '/p/a.perf.ts';
  const s = new Scopes();
  s.budget('jank', { p50: 9, p95: 99 }, file);
  s.budget('jank', { ios: { p50: 2, p95: 10 }, android: { p50: 5, p95: 15 } }, file);
  s.budget('cpu', { android: { p95: 60 } }, file);
  let r: ReturnType<Scopes['resolve']> | undefined;
  s.describe('d', () => {
    s.budget('jank', { ios: { p95: 20 } }, file);
    r = s.resolve(file, 't');
  }, file);
  assert.deepEqual(r?.byPlatform.ios.budgets.jank, { p95: 20 });
  assert.deepEqual(r?.byPlatform.android.budgets.jank, { p50: 5, p95: 15 });
  assert.deepEqual(r?.byPlatform.android.budgets.cpu, { p95: 60 });
  assert.equal(r?.byPlatform.ios.budgets.cpu, undefined);
  assert.deepEqual(r?.budgets.jank, { p50: 9, p95: 99 });
  // same result as the perf.platform spelling
  const t = new Scopes();
  t.budget('jank', { p50: 9, p95: 99 }, file);
  t.platform('ios', () => t.budget('jank', { p50: 2, p95: 10 }, file), file);
  t.platform('android', () => t.budget('jank', { p50: 5, p95: 15 }, file), file);
  const o = s.resolve(file, 'o'), q = t.resolve(file, 'o');
  assert.deepEqual(o.byPlatform.ios.budgets.jank, q.byPlatform.ios.budgets.jank);
  assert.deepEqual(o.byPlatform.android.budgets.jank, q.byPlatform.android.budgets.jank);
  // inside perf.platform: own platform ok, other platform rejected
  t.platform('ios', () => t.budget('hitch', { ios: { p50: 1 } }, file), file);
  assert.deepEqual(t.resolve(file, 'o').byPlatform.ios.budgets.hitch, { p50: 1 });
  assert.throws(() => t.platform('ios', () => t.budget('hitch', { android: { p50: 1 } }, file), file), /'android' value inside perf\.platform\('ios'/);
});

test('perf.budget: clear errors for unknown platform keys and malformed limits', () => {
  const s = new Scopes();
  const f = '/p/a.perf.ts';
  assert.throws(() => s.budget('jank', { ios: { p50: 1 }, windows: { p50: 1 } } as never, f), /unknown platform 'windows'/);
  assert.throws(() => s.budget('jank', { web: { p50: 1 } } as never, f), /unknown key 'web'/);
  assert.throws(() => s.budget('jank', { p50: 1, ios: { p50: 1 } } as never, f), /can't be mixed with platform keys/);
  assert.throws(() => s.budget('jank', { ios: {} } as never, f), /'ios' limits are/);
  assert.throws(() => s.budget('jank', { ios: { p99: 1 } } as never, f), /'ios' limits are/);
  assert.throws(() => s.budget('jank', { ios: 5 } as never, f), /'ios' limits are/);
  assert.throws(() => s.budget('jank', {} as never, f), /plain limits are/);
  assert.throws(() => s.budget('jank', null as never, f), /limits are/);
  assert.throws(() => s.budget('jank', { p50: 'x' } as never, f), /plain limits are/);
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

test('perf.platform: budgets and environment resolve per platform, inner scope wins', () => {
  perf.budget('cpu', { p50: 50 });
  perf.platform('ios', () => {
    perf.budget('fullDisplay', { p50: 1200 });
    perf.budget('cpu', { p50: 30 });
  });
  perf.environment({ network: 'online', install: { ios: 'keep', android: 'clear-data' } });
  perf.describe('inner', () => {
    perf.budget('cpu', { p50: 60 }); // inner generic beats outer platform-specific
    perf('t', body);
  });
  perf('outer', body);
  const r = scopes.resolve(callerFile(), 'outer');
  assert.deepEqual(r.byPlatform.ios.budgets, { cpu: { p50: 30 }, fullDisplay: { p50: 1200 } });
  assert.deepEqual(r.byPlatform.android.budgets, { cpu: { p50: 50 } });
  assert.deepEqual(r.byPlatform.ios.environment, { network: 'online', install: 'keep' });
  assert.deepEqual(r.byPlatform.android.environment, { network: 'online', install: 'clear-data' });
  assert.deepEqual(r.budgets, { cpu: { p50: 50 } }, 'the platform-independent view is unchanged');
});

test('perf.platform: inner scope generic call overrides outer platform call', () => {
  const s = new Scopes();
  s.platform('ios', () => s.budget('cpu', { p50: 30 }, 'f'), 'f');
  s.describe('d', () => s.budget('cpu', { p50: 60 }, 'f'), 'f');
  // resolve is called while the describe is still on the stack in registration; emulate with a nested scope
  let eff: unknown;
  s.describe('e', () => {
    s.budget('cpu', { p50: 60 }, 'f');
    eff = s.resolve('f', 't').byPlatform.ios.budgets;
  }, 'f');
  assert.deepEqual(eff, { cpu: { p50: 60 } });
});

test('perf.platform: rejects other calls, nesting, bad platforms and async bodies', () => {
  const s = new Scopes();
  assert.throws(() => s.platform('ios', () => s.iterations({ warmup: 0, measured: 1 }, 'f'), 'f'), /only perf.budget and perf.environment/);
  assert.throws(() => s.platform('ios', () => s.platform('android', () => {}, 'f'), 'f'), /nested/);
  assert.throws(() => s.platform('web' as never, () => {}, 'f'), /'ios' or 'android'/);
  assert.throws(() => s.platform('ios', (async () => {}) as never, 'f'), /synchronous/);
  assert.throws(() => s.platform('ios', () => s.environment({ install: { android: 'keep' } }, 'f'), 'f'), /inside perf.platform\('ios'/);
  assert.throws(() => s.environment({ install: { ios: 'bogus' } } as never, 'f'), /install must be/);
});
