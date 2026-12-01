import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { wiringContent } from './init.ts';

const require = createRequire(import.meta.url);

test('the generated mocking file typechecks without Node types (a bare RN tsconfig)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'perf-wiring-'));
  try {
    const check = (source: string) => {
      writeFileSync(join(dir, 'index.ts'), source);
      writeFileSync(join(dir, 'env.d.ts'), 'declare function require(id: string): any;\ndeclare module "perfkit-cli/native" { export const startPerfMocking: (o: unknown) => void; }\n');
      const tsc = require.resolve('typescript/bin/tsc');
      writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({ compilerOptions: { noEmit: true, strict: true, skipLibCheck: true, types: [], lib: ['es2020'], target: 'es2020', module: 'esnext', moduleResolution: 'bundler' }, files: ['index.ts', 'env.d.ts'] }));
      const r = spawnSync(process.execPath, [tsc, '-p', join(dir, 'tsconfig.json')], { encoding: 'utf8' });
      return r.stdout + r.stderr;
    };
    const wiring = wiringContent('https://api.example.com');
    assert.doesNotMatch(check(wiring), /Cannot find name 'process'/);
    assert.equal(check(wiring).trim(), '');
    // control: without the declaration, tsc does complain (so the test would catch a regression)
    assert.match(check(wiring.replace(/declare const process.*\n/, '')), /Cannot find name 'process'/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the babel plugin still inlines PERF_MOCKING in the generated file and drops the guarded block when off', () => {
  const babel = require('@babel/core');
  const plugin = require('./babel.cjs');
  const run = (flag: string | undefined) => {
    const saved = process.env.PERF_MOCKING;
    if (flag === undefined) delete process.env.PERF_MOCKING;
    else process.env.PERF_MOCKING = flag;
    try {
      return babel.transformSync(wiringContent('https://api.example.com'), { filename: 'index.ts', plugins: [plugin], presets: [require.resolve('@babel/preset-typescript')], babelrc: false, configFile: false }).code as string;
    } finally {
      if (saved === undefined) delete process.env.PERF_MOCKING;
      else process.env.PERF_MOCKING = saved;
    }
  };
  const on = run('1');
  assert.match(on, /"1" === "1"/);
  assert.match(on, /startPerfMocking/);
  assert.doesNotMatch(on, /declare const|process\.env\./);
  const off = run(undefined);
  assert.doesNotMatch(off, /startPerfMocking|require\(/);
});
