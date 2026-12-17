import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { contractFiles, STARTUP_FILE, startupContract } from './startup-contract.ts';

const roots: string[] = [];
after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));
const project = (files: Record<string, string> = {}): string => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'perf-startup-')));
  roots.push(root);
  for (const [name, text] of Object.entries({ 'e2e.config.ts': 'export default {};\n', ...files })) {
    mkdirSync(join(root, name, '..'), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  return root;
};

test('a project without contracts gets the app start test, written once', async () => {
  const root = project();
  const file = join(root, STARTUP_FILE);
  assert.deepEqual(await contractFiles(root), [file]);
  assert.equal(readFileSync(file, 'utf8'), startupContract());
  const { mtimeMs } = statSync(file);
  await contractFiles(root);
  assert.equal(statSync(file).mtimeMs, mtimeMs, 'an unchanged file is not rewritten');
  writeFileSync(file, '// from an older version\n');
  await contractFiles(root);
  assert.equal(readFileSync(file, 'utf8'), startupContract(), 'an outdated one is');
});

test('a project with its own contract runs that alone, and the app start test goes away', async () => {
  const root = project();
  await contractFiles(root);
  writeFileSync(join(root, 'performance/home.perf.ts'), '');
  assert.deepEqual(await contractFiles(root), [join(root, 'performance/home.perf.ts')]);
  assert.equal(existsSync(join(root, STARTUP_FILE)), false);
});

test('startup.full in perf.config.ts names the full display', async () => {
  const root = project({ 'package.json': '{"type":"module"}', 'perf.config.ts': "export default { startup: { full: 'home.lcp' } };\n" });
  const [file] = await contractFiles(root);
  assert.match(readFileSync(file, 'utf8'), /^perf\.display\(\{ full: "home\.lcp" \}\);$/m);
  assert.doesNotMatch(startupContract(), /perf\.display/);
});

test('the written file is a contract perfkit-cli can load: one test, no mocks, the network left open', () => {
  const root = project();
  mkdirSync(join(root, 'node_modules/perfkit-cli'), { recursive: true });
  // the package resolves to these sources, so the contract and the loader share one registry as they do in an app
  const src = fileURLToPath(new URL('.', import.meta.url));
  writeFileSync(join(root, 'node_modules/perfkit-cli/package.json'), JSON.stringify({ name: 'perfkit-cli', type: 'module', exports: './index.js' }));
  writeFileSync(join(root, 'node_modules/perfkit-cli/index.js'), `export { perf } from ${JSON.stringify(join(src, 'perf.ts'))};\n`);
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', `const { loadAllContracts } = await import(${JSON.stringify(join(src, 'manifest.ts'))}); console.log(JSON.stringify(await loadAllContracts(${JSON.stringify(root)})));`], { cwd: root, encoding: 'utf8' });
  const [only, ...others] = JSON.parse(out.trim().split('\n').at(-1)!);
  assert.equal(others.length, 0);
  assert.deepEqual([only.title, only.file, only.mocks, only.unmocked], ['app startup', 'startup.perf.ts', {}, 'passthrough']);
});
