import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createProgress, followTests, noteTest, progressFromEnv, type Post, type ProgressState } from './progress.ts';

/** A service that answers each request only when told to. */
function service() {
  const sent: { url: string; headers: Record<string, string>; state: ProgressState; answer: () => void }[] = [];
  const post: Post = (url, init) =>
    new Promise<void>((answer) => sent.push({ url, headers: init.headers as Record<string, string>, state: JSON.parse(String(init.body)), answer }));
  return { sent, post };
}

const settle = () => new Promise((r) => setImmediate(r));

test('without a progress URL nothing reports', () => {
  assert.equal(progressFromEnv({ PERFKIT_PROGRESS_TOKEN: 'x' }), null);
});

test('each change sends the whole state with the token, and changes made while a request is out go as one', async () => {
  const { sent, post } = service();
  const progress = createProgress('https://platform.test/progress', 'secret', post);
  progress.starting(['open the list', 'open the albums']);
  progress.launch({ side: 'base', n: 1, of: 10, retry: 0 });
  progress.running(['open the list']);
  assert.equal(sent.length, 1, 'one request at a time');
  assert.equal(sent[0].url, 'https://platform.test/progress');
  assert.equal(sent[0].headers.authorization, 'Bearer secret');
  assert.deepEqual(sent[0].state, {
    schema: 1, seq: 1, phase: 'starting', launch: null, running: [],
    tests: { 'open the list': { base: 0, head: 0 }, 'open the albums': { base: 0, head: 0 } },
  });

  sent[0].answer();
  await settle();
  assert.equal(sent.length, 2);
  assert.equal(sent[1].state.seq, 2);
  assert.equal(sent[1].state.phase, 'testing');
  assert.deepEqual(sent[1].state.launch, { side: 'base', n: 1, of: 10, retry: 0 });
  assert.deepEqual(sent[1].state.running, ['open the list']);

  progress.launched('base', ['open the list'], [{ title: 'open the albums', status: 'could-not-run' }]);
  sent[1].answer();
  await settle();
  assert.deepEqual(sent[2].state.running, []);
  assert.deepEqual(sent[2].state.tests, {
    'open the list': { base: 1, head: 0 },
    'open the albums': { base: 0, head: 0, status: 'could-not-run' },
  });
});

test('the same running tests again send nothing, and nothing is sent once closed', async () => {
  const { sent, post } = service();
  const progress = createProgress('https://platform.test/progress', undefined, post);
  progress.running(['open the list', 'open the albums']);
  sent[0].answer();
  await settle();
  progress.running(['open the list', 'open the albums']);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].headers.authorization, undefined);
  assert.deepEqual(sent[0].state.running, ['open the list', 'open the albums']);
  progress.close();
  progress.running([]);
  await settle();
  assert.equal(sent.length, 1);
});

test('a service that fails or never answers costs the comparison nothing', async () => {
  let hangingPosts = 0;
  const failing = createProgress('https://platform.test/progress', 't', () => Promise.reject(new Error('down')));
  const hanging = createProgress('https://platform.test/progress', 't', () => (hangingPosts++, new Promise(() => {})));
  // a real request to a port nothing listens on
  const refused = createProgress('http://127.0.0.1:9/progress', 't', fetch);
  for (const progress of [failing, hanging, refused]) {
    progress.starting(['a']);
    // each call returns at once: nothing to await, and nothing is queued behind a request that never ends
    for (let n = 1; n <= 100; n++) assert.equal(progress.launch({ side: n % 2 ? 'base' : 'head', n, of: 100, retry: 0 }), undefined);
  }
  assert.equal(hangingPosts, 1);
  await new Promise((r) => setTimeout(r, 200));
  // a failed request leaves it able to send again
  let posts = 0;
  const recovering = createProgress('https://platform.test/progress', 't', () => (++posts === 1 ? Promise.reject(new Error('down')) : Promise.resolve()));
  recovering.running(['a']);
  await settle();
  recovering.running(['b']);
  await settle();
  assert.equal(posts, 2);
});

test('the fixture notes tests only when the comparison asks for it, and never throws', () => {
  const dir = mkdtempSync(join(tmpdir(), 'perfkit-progress-'));
  try {
    const file = join(dir, 'base-1.progress.jsonl');
    noteTest('open the list', 'started', {});
    noteTest('open the list', 'started', { PERFKIT_PROGRESS_FILE: file });
    noteTest('open the list', 'ended', { PERFKIT_PROGRESS_FILE: file });
    noteTest('x', 'started', { PERFKIT_PROGRESS_FILE: join(dir, 'missing', 'f.jsonl') });
    assert.equal(readFileSync(file, 'utf8'), '{"test":"open the list","state":"started"}\n{"test":"open the list","state":"ended"}\n');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('following a launch reports the tests running, across partial lines and split characters', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'perfkit-progress-'));
  try {
    const file = join(dir, 'head-1.progress.jsonl');
    const seen: string[][] = [];
    const stop = followTests(file, (t) => seen.push(t), 10);
    await new Promise((r) => setTimeout(r, 30));
    const line = (test: string, state: string) => Buffer.from(JSON.stringify({ test, state }) + '\n');
    const albums = line('öffne die Alben 📀', 'started');
    const cut = albums.indexOf(Buffer.from('📀')) + 2;
    appendFileSync(file, Buffer.concat([line('open the list', 'started'), line('open the list', 'ended'), albums.subarray(0, cut)]));
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(seen, [[]]);
    appendFileSync(file, Buffer.concat([albums.subarray(cut), Buffer.from('not json\n')]));
    stop();
    assert.deepEqual(seen, [[], ['öffne die Alben 📀']]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('tests that run at once, in parallel workers, are all reported until each ends', () => {
  const dir = mkdtempSync(join(tmpdir(), 'perfkit-progress-'));
  try {
    const file = join(dir, 'base-1.progress.jsonl');
    const seen: string[][] = [];
    const env = { PERFKIT_PROGRESS_FILE: file };
    noteTest('open the list', 'started', env);
    noteTest('open the albums', 'started', env);
    followTests(file, (t) => seen.push(t), 60_000)();
    noteTest('open the list', 'ended', env);
    const stop = followTests(file, (t) => seen.push(t), 60_000);
    stop();
    assert.deepEqual(seen, [['open the list', 'open the albums'], ['open the albums']]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('following a file that is never written reports nothing', () => {
  const seen: string[][] = [];
  followTests(join(tmpdir(), 'perfkit-progress-none', 'x.jsonl'), (t) => seen.push(t), 60_000)();
  assert.deepEqual(seen, []);
});
