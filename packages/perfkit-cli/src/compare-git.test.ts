import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { contractsFingerprint, copyContracts, depsFingerprint, ensureWorktree, headInfo, installArgvFor, prepareDeps, projectInWorktree, removeWorktree, resolveBase, toolFingerprint, worktreeDir } from './compare-git.ts';
import { parsePmPaths } from './compare-device.ts';

const sh = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'commit.gpgsign=false', ...a], { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();
const write = (root: string, rel: string, text: string) => {
  mkdirSync(join(root, rel, '..'), { recursive: true });
  writeFileSync(join(root, rel), text);
};

/** A repo with main (one commit) and a feature branch (one more), a project at apps/app. */
function repo() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cmp-git-')));
  sh(root, 'init', '-q', '-b', 'main');
  write(root, 'package.json', '{"workspaces":["apps/*"]}');
  write(root, 'yarn.lock', 'lock v1');
  write(root, 'apps/app/package.json', '{"name":"app","devDependencies":{"perfkit-cli":"workspace:*"}}');
  write(root, 'apps/app/e2e.config.ts', 'export default {}');
  write(root, '.gitignore', 'node_modules\nperformance/reports\n');
  sh(root, 'add', '-A');
  sh(root, 'commit', '-q', '-m', 'main');
  sh(root, 'checkout', '-q', '-b', 'feature');
  write(root, 'apps/app/src.ts', 'one');
  sh(root, 'add', '-A');
  sh(root, 'commit', '-q', '-m', 'feature');
  return root;
}

test('default base is where HEAD left main; --base takes any commit-ish; an unknown ref is an error', () => {
  const root = repo();
  const mainSha = sh(root, 'rev-parse', 'main');
  assert.deepEqual(resolveBase(root), { ref: 'main', sha: mainSha });
  sh(root, 'checkout', '-q', 'main');
  write(root, 'later.txt', 'x');
  sh(root, 'add', '-A');
  sh(root, 'commit', '-q', '-m', 'main moves on');
  sh(root, 'checkout', '-q', 'feature');
  assert.equal(resolveBase(root).sha, mainSha, 'merge-base, not the moved tip of main');
  assert.equal(resolveBase(root, 'HEAD~1').sha, mainSha);
  assert.throws(() => resolveBase(root, 'no-such-ref'), /not a commit, branch or tag/);
});

test('headInfo reports a dirty working tree', () => {
  const root = repo();
  assert.equal(headInfo(root).dirty, false);
  assert.equal(headInfo(root).ref, 'feature');
  write(root, 'apps/app/src.ts', 'changed');
  assert.equal(headInfo(root).dirty, true);
});

test('a base worktree is created once, reused for the same repo and moved to a new commit', () => {
  const root = repo();
  const home = mkdtempSync(join(tmpdir(), 'cmp-home-'));
  const base = resolveBase(root);
  const dir = worktreeDir(root, base.sha, home);
  assert.ok(dir.startsWith(home) && dir.endsWith(base.sha.slice(0, 9)));
  ensureWorktree(root, base.sha, dir);
  assert.equal(existsSync(join(dir, 'apps/app/src.ts')), false, 'the base does not have the feature file');
  write(dir, 'apps/app/leftover.txt', 'untracked');
  ensureWorktree(root, base.sha, dir);
  assert.equal(existsSync(join(dir, 'apps/app/leftover.txt')), false, 'untracked files are cleaned on reuse');
  assert.equal(projectInWorktree(root, join(root, 'apps/app'), dir), join(dir, 'apps/app'));
  removeWorktree(root, dir);
  assert.equal(existsSync(dir), false);
  assert.doesNotMatch(sh(root, 'worktree', 'list'), /cmp-home/);
});

test('the head contracts, fixtures and configs replace the base project\'s, reports excluded', () => {
  const head = mkdtempSync(join(tmpdir(), 'cmp-head-'));
  const base = mkdtempSync(join(tmpdir(), 'cmp-base-'));
  write(head, 'performance/posts.perf.ts', 'head contract');
  write(head, 'performance/generated/a.mock.json', '[1]');
  write(head, 'performance/reports/old.json', 'report');
  write(head, 'perf.config.ts', 'head cfg');
  write(head, 'e2e.config.ts', 'head e2e');
  write(base, 'performance/old.perf.ts', 'base contract');
  write(base, 'e2e.config.ts', 'base e2e');
  const copied = copyContracts(head, base);
  assert.equal(readFileSync(join(base, 'performance/posts.perf.ts'), 'utf8'), 'head contract');
  assert.equal(readFileSync(join(base, 'e2e.config.ts'), 'utf8'), 'head e2e');
  assert.equal(existsSync(join(base, 'performance/old.perf.ts')), false);
  assert.equal(existsSync(join(base, 'performance/reports')), false);
  assert.ok(copied.includes('performance/generated/a.mock.json') && copied.includes('perf.config.ts'));
});

test('contracts fingerprint changes with a contract, ignores reports', () => {
  const p = mkdtempSync(join(tmpdir(), 'cmp-fp-'));
  write(p, 'performance/a.perf.ts', '1');
  write(p, 'e2e.config.ts', 'x');
  const a = contractsFingerprint(p);
  write(p, 'performance/reports/r.json', 'noise');
  assert.equal(contractsFingerprint(p), a);
  write(p, 'performance/a.perf.ts', '2');
  assert.notEqual(contractsFingerprint(p), a);
});

test('perfkit-cli fingerprint changes with any file of its build, and is fixed without one', () => {
  const dist = mkdtempSync(join(tmpdir(), 'cmp-tool-'));
  write(dist, 'cli.js', '1');
  write(dist, 'chunks/init.gradle', 'a');
  const a = toolFingerprint(dist);
  assert.equal(toolFingerprint(dist), a);
  write(dist, 'chunks/init.gradle', 'b');
  assert.notEqual(toolFingerprint(dist), a);
  assert.equal(toolFingerprint(join(dist, 'missing')), toolFingerprint(join(dist, 'also-missing')));
});

test('same lockfile and manifests: node_modules are cloned from the head; a different lockfile installs; a marker makes a reused worktree skip it', () => {
  const head = repo();
  const home = mkdtempSync(join(tmpdir(), 'cmp-home-'));
  write(head, 'node_modules/dep/index.js', 'dep');
  write(head, 'apps/app/node_modules/x/index.js', 'x');
  write(head, 'packages/tool/dist/cli.js', 'dist');
  const base = resolveBase(head);
  const wt = worktreeDir(head, base.sha, home);
  ensureWorktree(head, base.sha, wt);
  const logs: string[] = [];
  assert.equal(prepareDeps(head, wt, join(head, 'packages/tool/dist'), { log: (m) => logs.push(m) }), 'cloned');
  assert.equal(readFileSync(join(wt, 'apps/app/node_modules/x/index.js'), 'utf8'), 'x');
  assert.equal(readFileSync(join(wt, 'packages/tool/dist/cli.js'), 'utf8'), 'dist');
  assert.equal(prepareDeps(head, wt, undefined), 'reused');

  // the head's lockfile moves on: the base needs its own install
  write(head, 'yarn.lock', 'lock v2');
  const ran: string[][] = [];
  const wt2 = worktreeDir(head, base.sha, mkdtempSync(join(tmpdir(), 'cmp-home2-')));
  ensureWorktree(head, base.sha, wt2);
  assert.equal(prepareDeps(head, wt2, undefined, { run: (argv) => (ran.push(argv), true) }), 'installed');
  assert.deepEqual(ran, [['yarn', 'install', '--immutable']]);
  assert.throws(() => prepareDeps(head, ensureAndReturn(head, base.sha), undefined, { run: () => false }), /failed/);
  assert.notEqual(depsFingerprint(head), depsFingerprint(wt2));
});

function ensureAndReturn(head: string, sha: string): string {
  const wt = worktreeDir(head, sha, mkdtempSync(join(tmpdir(), 'cmp-home3-')));
  ensureWorktree(head, sha, wt);
  return wt;
}

test('install commands per package manager, adb pm path parsing', () => {
  assert.deepEqual(installArgvFor('npm'), ['npm', 'ci']);
  assert.deepEqual(installArgvFor('pnpm'), ['pnpm', 'install', '--frozen-lockfile']);
  assert.deepEqual(parsePmPaths('package:/data/app/x/base.apk\npackage:/data/app/x/split_config.apk\n'), ['/data/app/x/base.apk', '/data/app/x/split_config.apk']);
  assert.deepEqual(parsePmPaths(''), []);
});
