import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { execSandbox, runInSandbox, staticCheck } from './sandbox.ts';
import { parseDeclarations, validateAgainstType, validateConsistent } from './shape.ts';
import { runGenerator, type FixtureFile } from './fixtures.ts';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));

test('deterministic: same seed same data, different seed differs', () => {
  const g = '(i, rng) => ({ id: i, v: rng(), r: Math.random() })';
  assert.deepEqual(runInSandbox(g, 5, 7), runInSandbox(g, 5, 7));
  assert.notDeepEqual(runInSandbox(g, 5, 7), runInSandbox(g, 5, 8));
});

test('stored fixtures regenerate byte-identically from their generator', () => {
  const dir = join(ROOT, 'performance/generated');
  if (!existsSync(dir)) return;
  const files = readdirSync(dir).filter((f) => f.endsWith('.mock.json'));
  for (const f of files.slice(0, 2)) {
    const fx = JSON.parse(readFileSync(join(dir, f), 'utf8')) as FixtureFile;
    const seed = (fx.meta.options as { seed?: number }).seed ?? 0;
    assert.deepEqual(runGenerator(fx.generator, fx.data.length, seed), fx.data, f);
  }
});

test('static check rejects every forbidden token', () => {
  for (const t of ['require', 'import', 'process', 'globalThis', 'eval', 'Function', 'constructor', '__proto__', 'fetch', 'child_process']) {
    assert.match(String(staticCheck(`(i) => ({ x: ${t} })`)), new RegExp(t));
  }
  assert.equal(staticCheck('(i, rng) => ({ id: i, name: "Important" })'), undefined);
  assert.throws(() => runInSandbox('(i) => require("fs")', 1, 0), /forbidden token "require"/);
});

// Skip the static check: the process-level sandbox must hold on its own.
test('escape attempts cannot reach process.env, fs or the constructor chain', () => {
  const attempts = [
    '(i) => ({ e: this.constructor.constructor("return process.env")() })',
    '(i, rng) => ({ e: rng.constructor("return process.env.HOME")() })',
    '(i) => ({ e: Date.constructor("return 1")() })',
    '(i) => ({ e: [].filter.constructor("return process")() })',
    '(i) => ({ e: this.constructor.constructor("return process.mainModule.require(\'fs\').readdirSync(\'/\')")() })',
    '(i) => ({ e: require("fs").readdirSync("/") })',
    '(i) => ({ e: process.env })',
  ];
  for (const a of attempts) assert.throws(() => execSandbox(a, 1, 0, { timeoutMs: 5000 }), /failed in sandbox/, a);
});

test('generator sees no require / process / fetch', () => {
  const out = execSandbox('(i) => ({ n: typeof require, p: typeof process, f: typeof fetch })', 1, 0) as Record<string, string>[];
  assert.deepEqual(out[0], { n: 'undefined', p: 'undefined', f: 'undefined' });
});

test('infinite loop is killed', () => {
  const t0 = Date.now();
  assert.throws(() => runInSandbox('(i) => { while (true) {} }', 1, 0, { timeoutMs: 1500 }), /timed out|failed/);
  assert.ok(Date.now() - t0 < 8000);
});

test('memory bomb is killed', () => {
  assert.throws(
    () => runInSandbox('(i) => { const a = []; while (true) a.push(new Array(1e6).fill(i)); }', 1, 0, { maxHeapMb: 32, timeoutMs: 15000 }),
    /failed|timed out/,
  );
});

test('oversized output is rejected', () => {
  assert.throws(() => runInSandbox('(i) => ({ s: "x".repeat(100000) })', 50, 0, { maxOutputBytes: 100_000 }), /exceeded|failed/);
});

const SRC = 'type Company={name:string};type User={id:number;name:string;avatar:string|null;nick?:string;company:Company;tags:string[]};';
const ok = { id: 1, name: 'a', avatar: null, company: { name: 'c' }, tags: ['x'] };

test('shape: valid item passes, optional may be absent', () => {
  assert.equal(validateAgainstType([ok, { ...ok, nick: 'n', avatar: 'u' }], SRC, 'User'), undefined);
  assert.equal(parseDeclarations(SRC).size, 2);
});

test('shape: missing, extra, wrong primitive, bad nested all fail with a reason', () => {
  const { id: _id, ...noId } = ok;
  assert.match(String(validateAgainstType([noId], SRC, 'User')), /id is missing/);
  assert.match(String(validateAgainstType([{ ...ok, extra: 1 }], SRC, 'User')), /extra is not in the type/);
  assert.match(String(validateAgainstType([{ ...ok, id: '1' }], SRC, 'User')), /id should be number/);
  assert.match(String(validateAgainstType([{ ...ok, company: { name: 1 } }], SRC, 'User')), /company\.name should be string/);
  assert.match(String(validateAgainstType([{ ...ok, company: { name: 'c', z: 1 } }], SRC, 'User')), /company\.z/);
  assert.match(String(validateAgainstType([{ ...ok, tags: 'x' }], SRC, 'User')), /array/);
});

test('describe: consistent keys', () => {
  assert.equal(validateConsistent([{ a: 1 }, { a: 2 }]), undefined);
  assert.match(String(validateConsistent([{ a: 1 }, { b: 2 }])), /consistent/);
  assert.match(String(validateConsistent([{ a: 1 }, 3])), /plain object/);
  assert.match(String(validateConsistent([[1]])), /plain object/);
});
