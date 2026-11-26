import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { computeDisplay, DISPLAY_GRACE_MS } from './display.ts';
import { LabIngest, type LabBatch, type LabEvent } from './ingest.ts';
import { LabSink } from './sink.ts';
import { startMetrics } from '../session.ts';

/**
 * Four batches as the SDK sends them (protocol v2): a cold start (launch, fcp, lcp), an in-app navigation with the route-change mark,
 * a navigation without one, and a relaunch. One ping (rtt 20) gives host = tm + 4_000_000 (host timeline = epoch ms, origin 0).
 */
const recorded: { path: string; body: LabBatch }[] = JSON.parse(readFileSync(new URL('./fixtures/display-events.json', import.meta.url), 'utf8'));
const replay = (): LabIngest => {
  const ing = new LabIngest(0);
  recorded.forEach((r, i) => ing.push(r.body, 5_000_000 + i));
  return ing;
};
const H = 4_000_000;

test('events: placed on the host timeline, device time kept, epochs follow the relaunch', () => {
  const ev = replay().events();
  assert.equal(ev.length, 11);
  const launch = ev.filter((e) => e.name === 'app.launchStart');
  assert.deepEqual(launch.map((e) => [e.tm, e.at, e.epoch, e.kind, e.detail?.startType]), [
    [1_000_050, 5_000_050, 1, 'native', 'cold'],
    [1_020_000, 5_020_000, 2, 'native', 'cold'],
  ]);
  assert.deepEqual(ev.find((e) => e.name === 'app.fcp')?.dur, 400);
  assert.equal(ev[0].tm <= ev[ev.length - 1].tm, true, 'oldest first');
});

test('events: junk entries are dropped, an event before any ping is held back until a clock point exists', () => {
  const ing = new LabIngest(0);
  ing.push({ v: 2, events: [{ name: 'a', tm: 5 }, { name: '', tm: 6 }, { name: 'b', tm: NaN }, {} as never] }, 0);
  assert.equal(ing.eventCount, 1);
  assert.deepEqual(ing.events(), [], 'no ping yet: no host time');
  ing.push({ v: 2, pings: [{ t0: 0, t1: 0, th: 100 }] }, 1);
  assert.deepEqual(ing.events().map((e) => [e.name, e.at, e.kind]), [['a', 105, 'mark']]);
  ing.push({ v: 1, samples: [{ seq: 1, tm: 0, cpuMs: 0, memBytes: 1 }] }, 2); // a v1 batch (no events) is still fine
});

test('cold launch: durations run from app.launchStart; initialDisplay defaults to app.fcp', () => {
  const d = computeDisplay(replay().events(), H + 1_000_000, H + 1_001_300, { full: 'posts.lcp' });
  assert.deepEqual(d, { initialDisplay: 400, fullDisplay: 1200, start: 'launch' });
  // the second launch, same contract
  assert.deepEqual(computeDisplay(replay().events(), H + 1_019_980, H + 1_020_900, { full: 'posts.lcp' }), { initialDisplay: 300, fullDisplay: 800, start: 'launch' });
});

test('cold launch: an explicit initial replaces the app.fcp default', () => {
  const ev = replay().events();
  assert.equal(computeDisplay(ev, H + 1_000_000, H + 1_001_300, { initial: 'posts.lcp' }).initialDisplay, 1200);
});

test('navigation: durations run from the SDK route-change mark, not from the measure own start or the host t0', () => {
  const d = computeDisplay(replay().events(), H + 1_004_950, H + 1_005_950, { initial: 'posts.fcp', full: 'posts.lcp' });
  // route mark tm 1_005_000; fcp 1_005_180 -> 180; lcp 1_005_900 -> 900 (the measure itself says 880, from its own start 1_005_020)
  assert.deepEqual(d, { initialDisplay: 180, fullDisplay: 900, start: 'route' });
});

test('navigation: without initial there is no initialDisplay (no default off a cold launch), and that is not an error', () => {
  const d = computeDisplay(replay().events(), H + 1_004_950, H + 1_005_950, { full: 'posts.lcp' });
  assert.deepEqual(d, { initialDisplay: null, fullDisplay: 900, start: 'route' });
});

test('navigation without a route mark falls back to the measure own duration', () => {
  const d = computeDisplay(replay().events(), H + 1_010_000, H + 1_010_750, { initial: 'posts.fcp', full: 'posts.lcp' });
  assert.equal(d.start, 'measure');
  assert.equal(d.fullDisplay, 700);
  assert.equal(d.initialDisplay, null, 'posts.fcp never fired in this window');
  assert.match(d.note ?? '', /no 'posts.fcp' event/);
});

test('a missing event gives null with a note; nothing in the window gives nulls', () => {
  const ev = replay().events();
  const d = computeDisplay(ev, H + 1_015_000, H + 1_015_500, { full: 'posts.lcp' });
  assert.equal(d.fullDisplay, null);
  assert.equal(d.initialDisplay, null);
  assert.match(d.note ?? '', /no 'posts.lcp' event in the window/);
  assert.deepEqual(computeDisplay(ev, H + 1_015_000, H + 1_015_500), { initialDisplay: null, fullDisplay: null, start: 'measure' }, 'no spec: nothing to look for, no note');
});

test('window edges: slack before t0 and grace after t1 admit an event, anything further out does not', () => {
  const nav: LabEvent[] = [
    { name: 'app.navigation.route-change', kind: 'mark', tm: 1000, at: 990, epoch: 1 },
    { name: 'x.lcp', kind: 'measure', tm: 1900, at: 1900, epoch: 1 },
  ];
  assert.equal(computeDisplay(nav, 1000, 1500, { full: 'x.lcp' }).fullDisplay, 900, 'route mark 10 ms before t0 (clock error) still counts; lcp 400 ms after t1 is inside the grace');
  assert.equal(computeDisplay(nav, 1000, 1500 - 600, { full: 'x.lcp' }, { graceMs: 500 }).fullDisplay, null, 'lcp past t1 + grace');
  assert.equal(computeDisplay(nav, 1200, 1500, { full: 'x.lcp' }).fullDisplay, null, 'route mark long before t0 belongs to the previous iteration: no start, and x.lcp has no own start');
  assert.equal(DISPLAY_GRACE_MS > 0, true);
});

test('an event of an earlier process never ends a later launch', () => {
  const ev: LabEvent[] = [
    { name: 'app.launchStart', kind: 'native', tm: 5000, at: 5000, epoch: 2 },
    { name: 'x.lcp', kind: 'measure', tm: 5400, at: 5400, epoch: 1 }, // stale, same name, other epoch
    { name: 'x.lcp', kind: 'measure', tm: 5700, at: 5700, epoch: 2 },
  ];
  assert.equal(computeDisplay(ev, 4990, 6000, { full: 'x.lcp' }).fullDisplay, 700);
});

test('session.window with display: waits for the stream to pass t1 + grace, then reads the window from the sink events', async () => {
  const sink = new LabSink({ origin: 0 });
  recorded.forEach((r) => sink.handle(r.path, JSON.stringify(r.body)));
  const session = await startMetrics({ target: { platform: 'ios', kind: 'simulator', id: 'booted' }, appId: 'a.b', lab: sink, lateMs: 100 });
  try {
    // the newest sample (tm 1_020_100, host 5_020_100) is past t1 + grace for the navigation window
    const w = await session.window(H + 1_004_950, H + 1_005_950, { initial: 'posts.fcp', full: 'posts.lcp' });
    assert.deepEqual(w.display, { initialDisplay: 180, fullDisplay: 900, start: 'route' });
    assert.equal((await session.window(H + 1_004_950, H + 1_005_950)).display, undefined, 'not asked for: not computed');
  } finally {
    await session.stop();
  }
});
