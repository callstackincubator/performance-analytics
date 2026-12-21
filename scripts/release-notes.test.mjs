import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

const repo = 'https://github.com/example/sdk';

test('release-it renders the commits since the last tag as GitHub Markdown', (t) => {
  const temp = tmpdir();
  const prefix = join(temp, 'release-notes-');
  const cwd = mkdtempSync(prefix);
  t.after(() => rmSync(cwd, { recursive: true, force: true }));

  function git(...args) {
    const output = execFileSync('git', args, { cwd, encoding: 'utf8' });
    return output.trim();
  }

  function commit(message) {
    git('commit', '--allow-empty', '--no-gpg-sign', '-m', message);
  }

  function preview() {
    const cli = resolve('node_modules/release-it/bin/release-it.js');
    const config = resolve('.release-it.mjs');
    const args = [
      cli,
      '--config',
      config,
      '--changelog',
      '--dry-run',
      '--no-github',
      '--no-git.requireUpstream',
    ];
    return execFileSync(process.execPath, args, {
      cwd,
      encoding: 'utf8',
      stdio: 'pipe',
    });
  }

  git('init', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.com');
  git('remote', 'add', 'origin', repo);
  commit('feat: already released');
  git('tag', 'v1.0.0');
  commit('chore(release): bump version');
  commit('fix(docs): update a link');
  commit('update examples');
  const maintenance = preview();
  assert.equal(
    maintenance,
    `[Full changelog](${repo}/compare/v1.0.0...v1.0.1)\n`
  );

  commit('fix(ios): measure startup');
  const hash = git('rev-parse', 'HEAD');
  const shortHash = hash.slice(0, 7);
  commit('refactor: share code (#2)');
  commit('perf(android): reduce allocations (#3)');
  commit('feat(sdk/ios): add metrics (#4)');
  commit('feat(sdk): expose `flushNow()` (#5)');
  commit('feat(sdk/ios): track frames (#6)');
  commit('feat(android): add metrics (#7)');
  commit('feat(sdk)!: rename adapters (#8)');
  commit(
    'fix(ios): change units (#9)\n\nBREAKING CHANGE: Use bytes\ninstead of KB.\nReviewed-by: Test'
  );
  const directory = join(cwd, '.github/release-notes');
  mkdirSync(directory, { recursive: true });
  const intro = join(directory, '2.0.0.md');
  writeFileSync(intro, 'Rebuild your app.\n');

  const notes = preview();
  assert.equal(
    notes,
    `Rebuild your app.

## Breaking changes
- **iOS**
  - change units ([#9](${repo}/pull/9))
    Use bytes instead of KB.
- **SDK**
  - rename adapters ([#8](${repo}/pull/8))
## Features
- **Android**
  - add metrics ([#7](${repo}/pull/7))
- **SDK**
  - expose \`flushNow()\` ([#5](${repo}/pull/5))
  - **iOS**
    - track frames ([#6](${repo}/pull/6))
    - add metrics ([#4](${repo}/pull/4))
## Fixes
- **iOS**
  - measure startup ([${shortHash}](${repo}/commit/${hash}))
## Performance
- **Android**
  - reduce allocations ([#3](${repo}/pull/3))
## Other changes
- **General**
  - share code ([#2](${repo}/pull/2))

[Full changelog](${repo}/compare/v1.0.0...v2.0.0)
`
  );
});
