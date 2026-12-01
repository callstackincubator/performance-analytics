import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { satisfies, versionProblems } from './compat.ts';
import { missingPrerequisites } from './init.ts';

test('satisfies: the range forms e2e packages use', () => {
  assert.ok(satisfies('0.26.0', '>=0.26.0 <1'));
  assert.ok(!satisfies('0.25.9', '>=0.26.0 <1'));
  assert.ok(!satisfies('1.0.0', '>=0.26.0 <1'));
  assert.ok(satisfies('0.12.9', '^0.12.7'));
  assert.ok(!satisfies('0.13.0', '^0.12.7'));
  assert.ok(satisfies('1.4.0', '^1.2.0 || ^2'));
  assert.ok(satisfies('3.0.0', '*'));
  assert.ok(satisfies('1.2.5', '~1.2.3') && !satisfies('1.3.0', '~1.2.3'));
});

const OWN = { peerDependencies: { e2e: '>=0.26.0 <1', '@e2e-dev/mobile': '>=0.13.0 <1', '@e2e-dev/core': '>=0.26.0 <1' }, devDependencies: { e2e: '0.26.0', '@e2e-dev/mobile': '0.13.0', '@e2e-dev/core': '0.26.0' } };

function app(pkgs: Record<string, { version: string; peerDependencies?: Record<string, string> }>, lock = 'yarn.lock') {
  const root = mkdtempSync(join(tmpdir(), 'perf-compat-'));
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'app', dependencies: { 'margelo-analytics-sdk': '*' }, devDependencies: { e2e: '*' } }));
  writeFileSync(join(root, lock), '');
  for (const [name, m] of Object.entries(pkgs)) {
    mkdirSync(join(root, 'node_modules', name), { recursive: true });
    writeFileSync(join(root, 'node_modules', name, 'package.json'), JSON.stringify({ name, ...m }));
  }
  return root;
}

test('versionProblems: a consistent set passes; nothing installed passes', () => {
  const ok = app({ e2e: { version: '0.26.0' }, '@e2e-dev/core': { version: '0.26.0' }, '@e2e-dev/mobile': { version: '0.13.0', peerDependencies: { e2e: '>=0.26.0 <1', '@e2e-dev/core': '>=0.26.0 <1' } } });
  const none = app({});
  try {
    assert.deepEqual(versionProblems(ok, 'yarn', OWN), []);
    assert.deepEqual(versionProblems(none, 'yarn', OWN), []);
  } finally {
    rmSync(ok, { recursive: true });
    rmSync(none, { recursive: true });
  }
});

test('versionProblems: mobile needing a newer e2e and a missing core prints one package-manager-aware fix', () => {
  const root = app({ e2e: { version: '0.23.1' }, '@e2e-dev/mobile': { version: '0.13.0', peerDependencies: { e2e: '>=0.26.0 <1', '@e2e-dev/core': '>=0.26.0 <1' } } });
  try {
    const [p] = versionProblems(root, 'yarn', OWN);
    assert.match(p.problem, /e2e 0\.23\.1 is outside the range perfkit-cli supports/);
    assert.match(p.problem, /@e2e-dev\/mobile 0\.13\.0 needs e2e >=0\.26\.0 <1, but 0\.23\.1 is installed/);
    assert.match(p.problem, /needs @e2e-dev\/core >=0\.26\.0 <1, which is not installed/);
    assert.equal(p.fix, 'yarn add -D -E e2e@0.26.0 @e2e-dev/mobile@0.13.0 @e2e-dev/core@0.26.0');
    assert.equal(versionProblems(root, 'pnpm', OWN)[0].fix.split(' ').slice(0, 4).join(' '), 'pnpm add -D -E');
    assert.equal(versionProblems(root, 'npm', OWN)[0].fix.split(' ').slice(0, 2).join(' '), 'npm install');
  } finally {
    rmSync(root, { recursive: true });
  }
});

test('missingPrerequisites includes the version problem, reading the lockfile for the command', () => {
  const root = app({ e2e: { version: '0.10.0' } });
  writeFileSync(join(root, 'e2e.config.ts'), "import { mobile } from '@e2e-dev/mobile';\nexport default {};\n");
  try {
    const item = missingPrerequisites(root).find((p) => p.name === 'e2e package versions');
    assert.ok(item);
    assert.match(item!.fix!, /^yarn add -D -E e2e@/);
  } finally {
    rmSync(root, { recursive: true });
  }
});
