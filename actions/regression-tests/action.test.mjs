import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parse } from 'yaml';

const actionDir = dirname(fileURLToPath(import.meta.url));
const action = parse(readFileSync(join(actionDir, 'action.yml'), 'utf8'));
const { steps } = action.runs;

let root;
let origin;
// The base branch before the pull request, the pull request's own commit, and the two merged.
let commits;

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

function commit(cwd, ...args) {
  const identity = ['-c', 'user.name=t', '-c', 'user.email=t@example.com'];
  return git(cwd, ...identity, '-c', 'commit.gpgsign=false', ...args);
}

function writeExecutable(path, content) {
  writeFileSync(path, content);
  chmodSync(path, 0o755);
}

before(() => {
  // git prints real paths, and macOS's temp folder is a link.
  root = realpathSync(mkdtempSync(join(tmpdir(), 'callstack-action-')));
  origin = join(root, 'origin');
  mkdirSync(origin);
  git(origin, 'init', '-q', '-b', 'main');
  git(origin, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
  commit(origin, 'commit', '-q', '--allow-empty', '-m', 'first');
  git(origin, 'checkout', '-q', '-b', 'feature');
  commit(origin, 'commit', '-q', '--allow-empty', '-m', 'change');
  git(origin, 'checkout', '-q', 'main');
  commit(origin, 'commit', '-q', '--allow-empty', '-m', 'second');
  git(origin, 'checkout', '-q', '-b', 'merged');
  commit(origin, 'merge', '-q', '--no-ff', '-m', 'merge', 'feature');
  const revisions = git(origin, 'rev-parse', 'main', 'feature', 'merged');
  const [base, head, merge] = revisions.split('\n');
  commits = { base, head, merge };

  // Stand in for npx and for ccache, which GitHub's runners install: each writes down what it was asked to
  // do, ccache with the cache folder it was given.
  const bin = join(root, 'bin');
  mkdirSync(bin);
  const stubs = { npx: '"$*"', ccache: '"$CCACHE_DIR: $*"' };
  for (const [name, record] of Object.entries(stubs)) {
    writeExecutable(
      join(bin, name),
      `#!/bin/bash\necho ${record} >> "$RUNNER_TEMP/${name}"\n`
    );
  }
  // macOS has no timeout command. Stand in for it, so the action's steps run there as on GitHub's Linux runners.
  const findTimeout = 'command -v timeout || command -v gtimeout';
  if (spawnSync('bash', ['-c', findTimeout]).status !== 0) {
    writeExecutable(
      join(bin, 'timeout'),
      '#!/bin/bash\nshift 2 # --kill-after and the time left\nexec "$@"\n'
    );
  }
});

after(() => rmSync(root, { recursive: true, force: true }));

// Runs one of the action's `run` steps in `cwd`, with GitHub's variables and the step's own env, filled in by `fill`.
function runStep(step, cwd, github, fill) {
  const output = join(github.RUNNER_TEMP, 'output');
  writeFileSync(output, '');
  const env = Object.entries(step.env ?? {}).map(([name, value]) => [
    name,
    fill(fill(value)),
  ]);
  const run = spawnSync(
    'bash',
    ['--noprofile', '--norc', '-eo', 'pipefail', '-c', step.run],
    {
      cwd,
      encoding: 'utf8',
      env: {
        PATH: [join(root, 'bin'), process.env.PATH].join(delimiter),
        GITHUB_ACTION_PATH: actionDir,
        GITHUB_OUTPUT: output,
        ...github,
        ...Object.fromEntries(env),
      },
    }
  );
  const outputs = {};
  for (const line of readFileSync(output, 'utf8').split('\n')) {
    const [name, ...value] = line.split('=');
    if (step.id && name) {
      outputs[`steps.${step.id}.outputs.${name}`] = value.join('=');
    }
  }
  return { log: run.stdout + run.stderr, exitCode: run.status, outputs };
}

// Fills `${{ name }}` in from `values`, and leaves out what isn't there, as GitHub does.
const fillFrom = (values) => (text) =>
  text.replace(/\$\{\{ (.+?) \}\}/g, (_, name) => values[name] ?? '');

// Runs the action's steps on a checkout of one commit without its history, as GitHub does.
function runAction({
  event,
  sha,
  inputs = {},
  isFork = false,
  before: pushedFrom = '',
  runnerOs,
  identityToken,
}) {
  const temp = mkdtempSync(join(root, 'run-'));
  const checkout = join(temp, 'checkout');
  git(temp, 'init', '-q', 'checkout');
  git(checkout, 'remote', 'add', 'origin', pathToFileURL(origin).href);
  git(checkout, 'fetch', '-q', '--depth=1', 'origin', sha);
  git(checkout, 'checkout', '-q', 'FETCH_HEAD');

  const outputs = {};
  const values = {
    'github.event.before': pushedFrom,
    'github.event.merge_group.base_sha': commits.base,
    'github.event.pull_request.head.repo.fork == true': String(isFork),
    'runner.temp': temp,
  };
  for (const [name, input] of Object.entries(action.inputs)) {
    values[`inputs.${name}`] = inputs[name] ?? input.default ?? '';
  }
  const github = {
    HOME: temp,
    GITHUB_EVENT_NAME: event,
    GITHUB_SHA: sha,
    RUNNER_TEMP: temp,
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: identityToken ?? 'token',
    ACTIONS_ID_TOKEN_REQUEST_URL: 'https://actions.example/identity',
    ...(runnerOs && { RUNNER_OS: runnerOs }),
  };

  let log = '';
  let exitCode = 0;
  for (const step of steps) {
    // Another action, like a cache, is GitHub's and doesn't run here.
    if (step.uses || (step.if && !outputs[step.if])) continue;
    const fill = fillFrom({ ...outputs, ...values });
    const ran = runStep(step, checkout, github, fill);
    log += ran.log;
    exitCode = ran.exitCode;
    if (exitCode !== 0) break;
    Object.assign(outputs, ran.outputs);
  }

  // What a stand-in was asked to do, with the run's temp folder written as `$TEMP`.
  function recorded(name) {
    const file = join(temp, name);
    if (!existsSync(file)) return [];
    const lines = readFileSync(file, 'utf8').replaceAll(temp, '$TEMP');
    return lines.split('\n').filter(Boolean);
  }
  return { log, exitCode, npx: recorded('npx'), ccache: recorded('ccache') };
}

const withKey = { 'api-key': 'key' };
const submitCheck =
  '--yes @callstack/cli@latest regression run $TEMP/regression-testing --json $TEMP/regression-testing/result.json --github-check --keep-days 0';

test('the action compares with the commit a pull request merges into, or the one before a push', () => {
  const pull = runAction({
    event: 'pull_request',
    sha: commits.merge,
    inputs: withKey,
  });
  assert.equal(pull.log, '');
  assert.deepEqual(pull.npx, [
    `--no-install callstack regression pack --base ${commits.base} --out $TEMP/regression-testing`,
    submitCheck,
  ]);

  const push = runAction({
    event: 'push',
    sha: commits.merge,
    before: commits.head,
    inputs: {
      ...withKey,
      'tests': 'feed checkout',
      'keep-days': '7',
    },
  });
  assert.equal(
    push.npx[0],
    `--no-install callstack regression pack feed checkout --base ${commits.head} --out $TEMP/regression-testing`
  );
  assert.doesNotMatch(push.npx[1], /--comment/);
  assert.match(push.npx[1], /--github-check --keep-days 7$/);

  // A branch's first push has nothing before it, so `callstack regression` picks the base.
  const first = runAction({
    event: 'push',
    sha: commits.head,
    before: '0'.repeat(40),
    inputs: withKey,
  });
  assert.equal(
    first.npx[0],
    '--no-install callstack regression pack --out $TEMP/regression-testing'
  );

  const named = runAction({
    event: 'pull_request',
    sha: commits.merge,
    inputs: { ...withKey, base: 'feature' },
  });
  assert.ok(named.npx[0].includes(`--base ${commits.head} `));
});

test('the action sets ccache up in the runner’s temp folder, so its cache can be saved for the next run', () => {
  const { ccache } = runAction({
    event: 'pull_request',
    sha: commits.merge,
    inputs: withKey,
  });
  assert.deepEqual(ccache, [
    '$TEMP/ccache: --set-config=hash_dir=false',
    '$TEMP/ccache: --set-config=compiler_check=content',
    '$TEMP/ccache: --set-config=max_size=1G',
    '$TEMP/ccache: --zero-stats',
  ]);
});

test('the action skips forks, which have no key, and fails when the key is forgotten', () => {
  const fork = runAction({
    event: 'pull_request',
    sha: commits.merge,
    isFork: true,
  });
  assert.equal(fork.exitCode, 0);
  assert.deepEqual([fork.npx, fork.ccache], [[], []]);
  assert.match(fork.log, /::warning title=Regression testing skipped/);

  const forgotten = runAction({ event: 'pull_request', sha: commits.merge });
  assert.equal(forgotten.exitCode, 1);
  assert.deepEqual(forgotten.npx, []);
  assert.match(forgotten.log, /api-key is empty/);
});

// A runner's home that keeps two repositories' builds, where `callstack regression` keeps them: each in its own folder.
function sharedRunner() {
  const home = mkdtempSync(join(root, 'runner-'));
  const repos = { a: join(home, 'work/a'), b: join(home, 'work/b') };
  for (const repo of Object.values(repos)) git(home, 'init', '-q', repo);
  // The layout of @callstack/cli: `worktreeDir` in its regression/compare-git, with the builds beside the worktrees.
  const buildsOf = (repo) => {
    const key = createHash('sha256').update(repo).digest('hex').slice(0, 8);
    return join(home, '.callstack/regression/compare', key, 'artifacts');
  };
  return { home, repos, buildsOf };
}

function stepOf(find) {
  const step = steps.find(find);
  assert.ok(step?.run, 'The action has no such step');
  return step;
}

test('the action finds the folder `callstack regression` keeps the repository’s builds in', () => {
  const { home, repos, buildsOf } = sharedRunner();
  const step = stepOf(({ id }) => id === 'builds');
  // The app may be in a folder of the repository: the builds are still the repository's.
  const app = join(repos.a, 'apps/mobile');
  mkdirSync(app, { recursive: true });
  const github = { HOME: home, RUNNER_TEMP: home };
  const found = runStep(step, app, github, fillFrom({}));
  assert.equal(found.exitCode, 0);
  assert.equal(found.outputs['steps.builds.outputs.dir'], buildsOf(repos.a));
  assert.notEqual(buildsOf(repos.a), buildsOf(repos.b));
});

test('keeping the commit’s build on the default branch removes only this repository’s other builds', () => {
  const { home, repos, buildsOf } = sharedRunner();
  const cleanup = stepOf(
    (step) => step.run && step.if === 'steps.pack.outputs.head-cached'
  );
  const sha = commits.head.slice(0, 9);
  const build = (repo, name) => join(buildsOf(repo), name, 'base.apk');
  const own = {
    commit: build(repos.a, `${sha}-abc-android`),
    head: build(repos.a, 'head-android'),
    older: build(repos.a, '123456789-abc-android'),
  };
  const other = build(repos.b, '123456789-abc-android');
  for (const apk of [...Object.values(own), other]) {
    mkdirSync(dirname(apk), { recursive: true });
    writeFileSync(apk, 'apk');
  }
  const fill = fillFrom({ 'steps.builds.outputs.dir': buildsOf(repos.a) });
  const github = { HOME: home, RUNNER_TEMP: home, GITHUB_SHA: commits.head };
  assert.equal(runStep(cleanup, repos.a, github, fill).exitCode, 0);
  assert.equal(existsSync(own.commit), true);
  assert.equal(existsSync(own.head), true);
  assert.equal(existsSync(own.older), false);
  // Another repository's base build, which its next run would have to build again.
  assert.equal(existsSync(other), true);
});

test('the action tests android, and stops before building for a platform it doesn’t know', () => {
  const android = runAction({
    event: 'pull_request',
    sha: commits.merge,
    inputs: { ...withKey, platform: 'android' },
  });
  assert.equal(android.npx.length, 2);

  for (const platform of ['iphone', 'Android', '']) {
    const other = runAction({
      event: 'pull_request',
      sha: commits.merge,
      inputs: { ...withKey, platform },
    });
    assert.equal(other.exitCode, 1);
    assert.deepEqual([other.npx, other.ccache], [[], []]);
    assert.ok(
      other.log.includes(
        `::error::platform is "${platform}". It has to be android or ios.`
      )
    );
  }
});

test('on iOS the action packs for an iPhone, without Gradle or ccache, and keeps its base builds apart', () => {
  const ios = {
    event: 'pull_request',
    sha: commits.merge,
    inputs: { ...withKey, platform: 'ios', tests: 'feed' },
  };
  const run = runAction({ ...ios, runnerOs: 'macOS' });
  assert.equal(run.exitCode, 0);
  assert.deepEqual(run.npx, [
    `--no-install callstack regression pack ios feed --base ${commits.base} --out $TEMP/regression-testing`,
    submitCheck,
  ]);
  assert.deepEqual(run.ccache, []);
  const gradle = steps.find(({ uses }) => uses?.startsWith('gradle/'));
  assert.equal(gradle.if, 'steps.key.outputs.android');

  const baseCaches = steps.flatMap((step) =>
    [step.with?.key, step.with?.['restore-keys']].filter((key) =>
      key?.startsWith('callstack-regression-base')
    )
  );
  assert.equal(baseCaches.length, 3);
  for (const key of baseCaches) {
    assert.match(
      key,
      /^callstack-regression-base-\$\{\{ inputs\.platform \}\}-/
    );
  }

  const linux = runAction({ ...ios, runnerOs: 'Linux' });
  assert.equal(linux.exitCode, 1);
  assert.deepEqual(linux.npx, []);
  assert.match(linux.log, /run the job on a macOS runner/);
});

test('a cancelled job stops the run its CLI started, and does nothing without one', () => {
  const stop = stepOf((step) => step.run && step.if?.startsWith('cancelled()'));
  const temp = mkdtempSync(join(root, 'cancelled-'));
  const fill = fillFrom({ 'inputs.cli-version': '0.3.0' });
  const github = { HOME: temp, RUNNER_TEMP: temp };
  const asked = join(temp, 'npx');

  // Cancelled before the run started, or with a CLI from before `regression stop`.
  assert.equal(runStep(stop, temp, github, fill).exitCode, 0);
  assert.equal(existsSync(asked), false);

  const folder = join(temp, 'regression-testing');
  mkdirSync(folder);
  writeFileSync(join(folder, 'started-run.json'), '{"id":"run","number":1}');
  assert.equal(runStep(stop, temp, github, fill).exitCode, 0);
  assert.equal(
    readFileSync(asked, 'utf8').trim(),
    `--yes @callstack/cli@0.3.0 regression stop ${folder}`
  );
});

test('merge queues compare the group with its base and submit a check', () => {
  const run = runAction({
    event: 'merge_group',
    sha: commits.merge,
    inputs: withKey,
  });
  assert.equal(run.exitCode, 0, run.log);
  assert.deepEqual(run.npx, [
    `--no-install callstack regression pack --base ${commits.base} --out $TEMP/regression-testing`,
    submitCheck,
  ]);
});

test('the workflow names the submission job separately from the device result', () => {
  const readme = readFileSync(join(actionDir, 'README.md'), 'utf8');
  const workflow = parse(readme.split('```yaml\n')[1].split('```')[0]);
  assert.equal(action.name, 'Callstack Regression Testing');
  assert.equal(workflow.name, action.name);
  assert.equal(workflow.jobs.submit.name, 'Build and submit');
  assert.equal(workflow.permissions['id-token'], 'write');
});

test('the Action has no waiting or PR comment inputs', () => {
  for (const input of ['wait', 'comment', 'github-token']) {
    assert.equal(Object.hasOwn(action.inputs, input), false);
  }
});

test('a CLI failure to confirm the GitHub check fails the job without resubmitting', () => {
  const temp = mkdtempSync(join(root, 'unconfirmed-'));
  writeExecutable(
    join(temp, 'npx'),
    '#!/bin/bash\necho "$*" >> "$RUNNER_TEMP/calls"\nexit 2\n'
  );
  const step = stepOf((step) => step.id === 'run');
  const github = {
    PATH: [temp, join(root, 'bin'), process.env.PATH].join(delimiter),
    RUNNER_TEMP: temp,
  };
  const fill = fillFrom({
    'steps.key.outputs.deadline': Math.floor(Date.now() / 1000) + 60,
  });
  assert.equal(runStep(step, temp, github, fill).exitCode, 2);
  const calls = readFileSync(join(temp, 'calls'), 'utf8').trim().split('\n');
  assert.equal(calls.length, 1);
  assert.match(calls[0], /--github-check/);
});

test('missing workflow identity fails before building', () => {
  const run = runAction({
    event: 'pull_request',
    sha: commits.merge,
    inputs: withKey,
    identityToken: '',
  });
  assert.equal(run.exitCode, 1);
  assert.deepEqual([run.npx, run.ccache], [[], []]);
  assert.match(run.log, /id-token write/);
});
