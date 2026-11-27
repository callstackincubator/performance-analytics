import assert from 'node:assert/strict';
import { test } from 'node:test';
import { computeFrames } from './frames.ts';
import type { LabEvent } from './ingest.ts';

/** A bucket of `frames` frames ending at host time `at`, spanning `dur` ms. */
const bucket = (at: number, frames: number, late: number, hitchMs = 0, dur = 100): LabEvent => ({
  name: 'app.frames', kind: 'native', tm: at, at, start: at - dur, dur, epoch: 1,
  detail: { frames: String(frames), late: String(late), hitchMs: String(hitchMs), overrunMs: '0', worstOverrunMs: '0' },
});

test('jank is late / frames over the buckets inside the window; hitch is ms per second', () => {
  const events = [bucket(1100, 6, 0), bucket(1200, 6, 3, 25), bucket(1300, 6, 1, 8), bucket(1400, 6, 0)];
  const f = computeFrames(events, 1000, 1400);
  assert.equal(f.frames, 24);
  assert.equal(f.jank, (4 / 24) * 100);
  assert.equal(f.hitch, 33 / 0.4);
});

test('buckets outside the window do not count; one straddling an edge counts in proportion', () => {
  const events = [bucket(900, 10, 10, 100), bucket(1050, 10, 4, 40), bucket(1500, 10, 0), bucket(1650, 10, 10, 100)];
  const f = computeFrames(events, 1000, 1600);
  // the bucket ending at 1050 spans 950..1050: half in; 1500 fully in; 1650 spans 1550..1650: half in
  assert.equal(f.frames, 5 + 10 + 5);
  assert.equal(f.jank, ((2 + 0 + 5) / 20) * 100);
});

test('an idle window (events exist, none in it) has no jank value and zero hitch', () => {
  const f = computeFrames([bucket(100, 6, 1, 5)], 1000, 2000);
  assert.equal(f.jank, null);
  assert.equal(f.hitch, 0);
  assert.equal(f.frames, 0);
});

test('no app.frames events at all: null with a note naming the requirement', () => {
  const f = computeFrames([{ name: 'app.fcp', kind: 'native', tm: 1, at: 1, epoch: 1 }], 0, 1000);
  assert.equal(f.jank, null);
  assert.equal(f.hitch, null);
  assert.match(f.note ?? '', /iOS 18/);
});

test('garbage detail values count as zero', () => {
  const e = bucket(1100, 6, 0);
  e.detail = { frames: '6', late: 'x', hitchMs: '-3' };
  const f = computeFrames([e], 1000, 1100);
  assert.equal(f.jank, 0);
  assert.equal(f.hitch, 0);
});

test('session.window on the lab sink gives jank and hitch of the same t0..t1 as cpu/memory', async () => {
  const { LabSink } = await import('./sink.ts');
  const { startMetrics } = await import('../session.ts');
  const sink = new LabSink({ origin: 0 });
  // device tm == host time (ping: t0 0, t1 0, th 0); samples every 100 ms with a frames event per interval
  const samples = Array.from({ length: 30 }, (_, i) => ({ seq: i + 1, tm: 100 * (i + 1), cpuMs: 10 * i, memBytes: 50 * 1024 * 1024 }));
  const events = samples.map((s) => ({ name: 'app.frames', kind: 'native', tm: s.tm, start: s.tm - 100, dur: 100, detail: { frames: '6', late: s.tm >= 1100 && s.tm <= 1300 ? '2' : '0', hitchMs: s.tm >= 1100 && s.tm <= 1300 ? '10' : '0', overrunMs: '0', worstOverrunMs: '0' } }));
  sink.handle('/lab/samples', JSON.stringify({ v: 2, samples, events, pings: [{ t0: 0, t1: 0, th: 0 }], sendTm: 3000 }));
  const session = await startMetrics({ target: { platform: 'ios', kind: 'simulator', id: 'booted' }, appId: 'a.b', lab: sink, lateMs: 100 });
  try {
    const w = await session.window(1000, 1500);
    assert.equal(w.frames?.frames, 30);
    assert.equal(w.frames?.jank, (6 / 30) * 100);
    assert.equal(w.frames?.hitch, 30 / 0.5);
    const quiet = await session.window(2000, 2300);
    assert.equal(quiet.frames?.jank, 0);
  } finally {
    await session.stop();
  }
});
