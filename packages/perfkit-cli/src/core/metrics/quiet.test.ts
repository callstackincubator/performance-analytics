import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTotalFrames, waitForQuiet, type FrameCounter } from './quiet.ts';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

test('parseTotalFrames reads the gfxinfo total', () => {
  assert.equal(parseTotalFrames('Stats since: 1ns\nTotal frames rendered: 42\nJanky frames: 3'), 42);
  assert.equal(parseTotalFrames('No process found for: a.b'), undefined);
});

test('waitForQuiet returns the time of the last new frame, not the end of the quiet period', async () => {
  const start = performance.now();
  // draws until 120 ms after start, then stops
  const read: FrameCounter = async () => Math.floor(Math.min(performance.now() - start, 120) / 10);
  const settled = await waitForQuiet(read, start, { quietMs: 80, pollMs: 10 });
  const end = performance.now();
  assert.ok(settled - start >= 110 && settled - start <= 170, `settled ${settled - start}`);
  assert.ok(end - settled >= 80, 'waited for the quiet period');
});

test('waitForQuiet returns `after` when nothing is drawn or the counter is unreadable', async () => {
  const after = performance.now();
  assert.equal(await waitForQuiet(async () => 7, after, { quietMs: 30, pollMs: 5 }), after);
  assert.equal(await waitForQuiet(async () => undefined, after), after);
});

test('waitForQuiet gives up after maxMs on a looping animation', async () => {
  let n = 0;
  const after = performance.now();
  const settled = await waitForQuiet(async () => n++, after, { quietMs: 50, pollMs: 5, maxMs: 60 });
  assert.ok(performance.now() - after < 150);
  assert.ok(settled > after);
  await sleep(0);
});
