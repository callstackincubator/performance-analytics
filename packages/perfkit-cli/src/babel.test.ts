import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { resetMetroCache } from './build.ts';

const require = createRequire(import.meta.url);
const babel = require('@babel/core');
const plugin = require('./babel.cjs');

const run = (code: string, env: Record<string, string | undefined>): string => {
  const saved = { ...process.env };
  for (const [k, v] of Object.entries(env)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  try {
    return babel.transformSync(code, { plugins: [plugin], babelrc: false, configFile: false }).code;
  } finally {
    for (const k of Object.keys(env)) saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]);
  }
};

test('babel plugin: inlines PERF_* as literals', () => {
  const out = run(`if (process.env.PERF_MOCKING === "1") { go(process.env["PERF_OTHER"]); }`, { PERF_MOCKING: '1', PERF_OTHER: 'x' });
  assert.equal(out, `if ("1" === "1") {\n  go("x");\n}`);
});

test('babel plugin: an unset value becomes undefined, so the guard is constant false', () => {
  assert.equal(run(`x(process.env.PERF_MOCKING)`, { PERF_MOCKING: undefined }), `x(undefined);`);
});

test('babel plugin: removes an if whose PERF_* guard is constant false, so its require()s are never resolved', () => {
  const src = `if (process.env.PERF_MOCKING === "1") { require("perfkit-cli/native"); }\nafter();`;
  assert.equal(run(src, { PERF_MOCKING: undefined }), `after();`);
});

test('babel plugin: a false guard keeps its else branch; true guards and other ifs are untouched', () => {
  assert.equal(run(`if (process.env.PERF_MOCKING) { a(); } else { b(); }`, { PERF_MOCKING: undefined }), `{\n  b();\n}`);
  assert.equal(run(`if (process.env.PERF_MOCKING === "1") { a(); }`, { PERF_MOCKING: '1' }), `if ("1" === "1") {\n  a();\n}`);
  assert.equal(run(`if (false) { a(); }`, {}), `if (false) {\n  a();\n}`);
});

test('babel plugin: leaves other variables, assignments and the env object alone', () => {
  const src = `a(process.env.NODE_ENV, process.env.EXPO_PUBLIC_X, process.env);\nprocess.env.PERF_MOCKING = "2";`;
  assert.equal(run(src, { PERF_MOCKING: '1' }), src);
});

test('resetMetroCache: removes the directory and tolerates a missing one', () => {
  const dir = mkdtempSync(join(tmpdir(), 'perf-metro-'));
  mkdirSync(join(dir, 'metro-cache/ab'), { recursive: true });
  writeFileSync(join(dir, 'metro-cache/ab/x'), 'stale');
  resetMetroCache(join(dir, 'metro-cache'));
  assert.ok(!existsSync(join(dir, 'metro-cache')));
  resetMetroCache(join(dir, 'metro-cache'));
  rmSync(dir, { recursive: true, force: true });
});
