import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { filesToPack, importsOf } from './pack-files.ts';

const project = (files: Record<string, string>): string => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'pack-files-')));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
};
const pkg = (version: string) => JSON.stringify({ version });
const opts = { always: ['e2e'], own: 'perfkit-cli' };

test('importsOf: every form that loads a module, none that is only a type or a comment', () => {
  assert.deepEqual(
    importsOf(`
      import a from 'a';
      import { b, c as d } from "./b";
      import * as e from '@scope/e/sub';
      import{f}from'f';
      import './side-effect';
      export { g } from './g';
      export * from './h';
      import type { T } from './types';
      const i = await import('i');
      const j = require('j');
      // import k from 'k';
      const important = 'from here';
    `),
    ['a', './b', '@scope/e/sub', 'f', './side-effect', './g', './h', 'i', 'j'],
  );
});

test('the contracts, what they import and the installed package versions; nothing else of the app', () => {
  const root = project({
    'package.json': '{}',
    'e2e.config.ts': `import { mobile } from '@e2e-dev/mobile'; import { join } from 'node:path';`,
    'performance/open.perf.ts': `import { perf } from 'perfkit-cli'; import { open } from './helpers/open'; import data from './data.json';`,
    'performance/helpers/open.ts': `import { ID } from '../../src/ids'; import { readFileSync } from 'fs';`,
    'performance/data.json': '{}',
    'src/ids.ts': `export const ID = 'x';`,
    'src/secret.ts': `export const KEY = 1;`,
    'node_modules/@e2e-dev/mobile/package.json': pkg('0.13.0'),
    'node_modules/e2e/package.json': pkg('0.26.0'),
  });
  assert.deepEqual(filesToPack(root, [join(root, 'e2e.config.ts'), join(root, 'performance/open.perf.ts')], opts), {
    files: ['e2e.config.ts', 'performance/data.json', 'performance/helpers/open.ts', 'performance/open.perf.ts', 'src/ids.ts'],
    packages: { '@e2e-dev/mobile': '0.13.0', e2e: '0.26.0' },
  });
});

test('says which file imports what cannot run on another machine', () => {
  const pack = (text: string, more: Record<string, string> = {}) => {
    const root = project({ 'package.json': '{}', 'c.perf.ts': text, 'node_modules/e2e/package.json': pkg('1.0.0'), ...more });
    return { root, run: () => filesToPack(root, [join(root, 'c.perf.ts')], opts) };
  };
  assert.throws(pack(`import './gone';`).run, /c\.perf\.ts imports '\.\/gone', which is not a file/);
  assert.throws(pack(`import 'left-pad';`).run, /c\.perf\.ts imports 'left-pad', which is not installed/);
  const outside = pack(`import '../outside';`);
  writeFileSync(join(outside.root, '..', 'outside.ts'), '');
  assert.throws(outside.run, /from outside the project/);
  const workspace = pack(`import 'our-lib';`, { 'packages/our-lib/package.json': pkg('0.0.0') });
  symlinkSync(join(workspace.root, 'packages/our-lib'), join(workspace.root, 'node_modules/our-lib'));
  assert.throws(workspace.run, /'our-lib', a package of this repository/);
});

test('an optional peer comes along when the project has it: npm would leave it out', () => {
  const e2e = JSON.stringify({ version: '1.0.0', peerDependencies: { '@ai-sdk/openai': '^4', playwright: '^1' } });
  const root = project({ 'package.json': JSON.stringify({ devDependencies: { '@ai-sdk/openai': '^4.0.0' } }), 'a.ts': '', 'node_modules/e2e/package.json': e2e, 'node_modules/@ai-sdk/openai/package.json': pkg('4.0.9') });
  assert.deepEqual(filesToPack(root, [join(root, 'a.ts')], opts).packages, { '@ai-sdk/openai': '4.0.9', e2e: '1.0.0' });
});

test('files that import each other are followed once', () => {
  const root = project({ 'package.json': '{}', 'a.ts': `import './b';`, 'b.ts': `import './a';`, 'node_modules/e2e/package.json': pkg('1.0.0') });
  assert.deepEqual(filesToPack(root, [join(root, 'a.ts')], opts).files, ['a.ts', 'b.ts']);
});
