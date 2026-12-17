import test from 'node:test';
import assert from 'node:assert/strict';
import { startMetrics, type Starters } from './session.ts';
import { LabSink } from './lab/sink.ts';
import type { MetricsTarget } from './types.ts';

const MB = 1024 * 1024;
/** Sample times far from the host's now, so the sink's own request times never land inside a test window (that reads as a network leak). */
const FAR = 60_000;
type Wire = { seq: number; tm: number; cpuMs?: number; cpuTicks?: number; memBytes: number };

const fake = (overrides: Partial<Starters> = {}): Starters => ({ ...overrides });
/** A sink that already holds lab batches; the ping makes device `tm` equal host ms, so a window is plain numbers. */
function sinkWith(samples: Wire[], extra: Record<string, unknown> = {}): LabSink {
  const sink = new LabSink({ origin: 0 });
  sink.handle('/lab/samples', JSON.stringify({ v: 2, samples, clkTck: 100, pings: [{ t0: 0, t1: 0, th: 0 }, { t0: FAR, t1: FAR, th: FAR }], sendTm: FAR + 3000, ...extra }));
  return sink;
}
const ticks = (n: number, mem: number, from = 0): Wire[] => Array.from({ length: n }, (_, i) => ({ seq: from + i + 1, tm: 100 * (from + i + 1), cpuTicks: 5 * (from + i + 1), memBytes: mem }));
const sim: MetricsTarget = { platform: 'ios', kind: 'simulator', id: 'U' };
const phone: MetricsTarget = { platform: 'android', kind: 'device', id: 'P' };
const emulator: MetricsTarget = { platform: 'android', kind: 'emulator', id: 'emulator-5554' };
const iphone: MetricsTarget = { platform: 'ios', kind: 'device', id: 'P' };

test('window reduces the lab samples: cpu from the tick counter and clkTck, memory peak in the window', async () => {
  // 100 clock ticks per second: 5 ticks (50 ms of CPU) per 100 ms sample = 50 %
  const samples: Wire[] = Array.from({ length: 20 }, (_, i) => ({ seq: i + 1, tm: FAR + 100 * (i + 1), cpuTicks: 5 * (i + 1), memBytes: (10 + i) * MB }));
  const s = await startMetrics({ target: emulator, appId: 'a.b', starters: fake(), lab: sinkWith(samples), lateMs: 50 });
  try {
    const r = await s.window(FAR + 500, FAR + 1500);
    assert.equal(r.cpu, 50);
    assert.equal(r.memory, 24); // peak in [500, 1500] is the sample at tm 1500 (i = 14): 24 MB
    assert.equal(r.gap, undefined);
  } finally {
    await s.stop();
  }
});

test('cpuTicks wins over cpuMs and uses the batch clkTck (Android: 250 Hz)', async () => {
  const samples: Wire[] = [
    { seq: 1, tm: FAR + 100, cpuTicks: 0, cpuMs: 0, memBytes: MB },
    { seq: 2, tm: FAR + 600, cpuTicks: 50, cpuMs: 999_999, memBytes: MB }, // 50 ticks at 250 Hz = 200 ms over 500 ms = 40 %
    { seq: 3, tm: FAR + 700, cpuTicks: 55, cpuMs: 999_999, memBytes: MB },
  ];
  const s = await startMetrics({ target: phone, appId: 'a.b', starters: fake(), lab: sinkWith(samples, { clkTck: 250 }), lateMs: 50 });
  try {
    const r = await s.window(FAR + 100, FAR + 600);
    assert.equal(r.cpu, 40);
  } finally {
    await s.stop();
  }
});

test('a window past the newest sample waits, then gives up with a gap', async () => {
  const s = await startMetrics({ target: phone, appId: 'a.b', starters: fake(), lab: sinkWith(ticks(5, MB)), lateMs: 60 });
  try {
    const late = await s.window(60_000, 61_000);
    assert.match(late.gap ?? '', /timed out/);
  } finally {
    await s.stop();
  }
});

test('sources are the lab stream alone on both platforms (no Perfetto, no helper binary)', async () => {
  for (const target of [phone, emulator, iphone, sim]) {
    const s = await startMetrics({ target, appId: 'a.b', starters: fake(), lab: sinkWith(ticks(3, MB)) });
    assert.deepEqual(s.sources, ['perfkit-lab']);
    await s.stop();
  }
});

/** `app.frames` events as the SDK sends them: one per 100 ms tick, `tm` its end, `start`..`tm` its span. */
const framesEvent = (tm: number, frames: number, late: number, hitchMs: number) => ({ name: 'app.frames', kind: 'native', tm, start: tm - 100, dur: 100, detail: { frames: String(frames), late: String(late), hitchMs: String(hitchMs) } });

test('Android frames: jank and hitch come from the app.frames events of the window, like iOS', async () => {
  const events = [framesEvent(FAR + 600, 6, 0, 0), framesEvent(FAR + 700, 6, 3, 40), framesEvent(FAR + 800, 6, 0, 0), framesEvent(FAR + 900, 6, 0, 0)];
  const s = await startMetrics({ target: phone, appId: 'a.b', starters: fake(), lab: sinkWith(Array.from({ length: 20 }, (_, i) => ({ seq: i + 1, tm: FAR + 100 * (i + 1), cpuTicks: i, memBytes: MB })), { events }), lateMs: 50 });
  try {
    const r = await s.window(FAR + 500, FAR + 900);
    assert.equal(r.frames?.frames, 24);
    assert.equal(r.frames?.jank, (3 / 24) * 100);
    assert.equal(r.frames?.hitch, 40 / 0.4); // 40 ms lost over a 0.4 s window
  } finally {
    await s.stop();
  }
});

test('Android display: app.fcp and the app\'s own measure give initialDisplay and fullDisplay from the launch', async () => {
  const events = [
    { name: 'app.launchStart', kind: 'native', tm: FAR + 100 },
    { name: 'app.fcp', kind: 'native', tm: FAR + 400, start: FAR + 100, dur: 300 },
    { name: 'posts.lcp', kind: 'measure', tm: FAR + 900, start: FAR + 500, dur: 400 },
  ];
  const s = await startMetrics({ target: phone, appId: 'a.b', starters: fake(), lab: sinkWith(ticks(40, MB, 600), { events }), lateMs: 50 });
  try {
    const r = await s.window(FAR + 50, FAR + 1000, { full: 'posts.lcp' });
    assert.equal(r.display?.initialDisplay, 300);
    assert.equal(r.display?.fullDisplay, 800);
    assert.equal(r.display?.start, 'launch');
    assert.equal(r.display?.note, undefined);
  } finally {
    await s.stop();
  }
});

test('an app that sent no events at all is told to rebuild for its own platform', async () => {
  const s = await startMetrics({ target: phone, appId: 'a.b', starters: fake(), lab: sinkWith(ticks(40, MB, 600)), lateMs: 50 });
  try {
    const r = await s.window(FAR + 50, FAR + 1000, { full: 'posts.lcp' });
    assert.match(r.display?.note ?? '', /perfkit-cli build android/);
    assert.equal(r.frames?.jank, null);
    assert.match(r.frames?.note ?? '', /no frames/);
  } finally {
    await s.stop();
  }
});

test('no lab samples from the app: the error names the Android lab build and adb reverse', async () => {
  await assert.rejects(startMetrics({ target: phone, appId: 'a.b', starters: fake(), lab: new LabSink(), firstSampleMs: 30, interactive: false }), /PerformanceAnalytics\.init.*perfkit-cli build android.*adb devices/s);
  await assert.rejects(startMetrics({ target: sim, appId: 'a.b', starters: fake(), lab: new LabSink(), firstSampleMs: 30, interactive: false }), /perfkit-cli build ios/);
});

test('settled is a no-op without a frame counter (iOS) and waits for quiet with one (Android)', async () => {
  const ios = await startMetrics({ target: sim, appId: 'a.b', starters: fake(), lab: sinkWith(ticks(3, MB)) });
  assert.equal(await ios.settled(123), 123);
  await ios.stop();
  const start = performance.now();
  const android = await startMetrics({
    target: emulator,
    appId: 'a.b',
    starters: fake({ frames: () => async () => Math.floor(Math.min(performance.now() - start, 60) / 10) }),
    lab: sinkWith(ticks(3, MB)),
    quiet: { quietMs: 40, pollMs: 5 },
  });
  const t1 = performance.now();
  const settled = await android.settled(t1);
  assert.ok(settled >= t1);
  await android.stop();
});

/** A start at FAR + 100, first paint at FAR + 400, the app's own measure at FAR + 900, in a process sampled since FAR + 200. */
const launchEvents = [
  { name: 'app.launchStart', kind: 'mark', tm: FAR + 100, start: FAR + 100, dur: 0 }, // the JS side marks it too, without the start type
  { name: 'app.launchStart', kind: 'native', tm: FAR + 100, detail: { startType: 'cold' } },
  { name: 'app.fcp', kind: 'native', tm: FAR + 400, start: FAR + 100, dur: 300 },
  { name: 'home.lcp', kind: 'measure', tm: FAR + 900, start: FAR + 500, dur: 400 },
];
const startedProcess: Wire[] = Array.from({ length: 40 }, (_, i) => ({ seq: i + 1, tm: FAR + 200 + 100 * i, cpuTicks: 10 + 5 * i, memBytes: (50 + i) * MB }));

test('a window with an app start is about the new process: cpu and memory from its start, and its uploads are no leak', async () => {
  const lab = sinkWith(startedProcess, { events: launchEvents });
  const s = await startMetrics({ target: phone, appId: 'a.b', starters: fake(), lab, lateMs: 50 });
  try {
    lab.ingest.io.push(FAR + 300); // the starting app uploads whenever it likes
    const r = await s.window(FAR + 50, FAR + 400, {});
    assert.equal(r.cpu, (200 / 300) * 100); // 20 ticks by FAR + 400, 300 ms after the start
    assert.equal(r.memory, 52);
    assert.equal(r.display?.initialDisplay, 300);
    assert.equal(r.gap, undefined);
  } finally {
    await s.stop();
  }
});

test('launched: waits for the first paint, or for the declared full display, of the process started after t0', async () => {
  const now = performance.now();
  // device clock = host clock, so the recorded start can be placed around now
  const at = (tm: number) => tm - FAR + now;
  const lab = new LabSink({ origin: 0 });
  const send = (events: typeof launchEvents, samples = startedProcess) =>
    lab.handle('/lab/samples', JSON.stringify({ v: 2, clkTck: 100, samples: samples.map((w) => ({ ...w, tm: at(w.tm) })), events: events.map((e) => ({ ...e, tm: at(e.tm) })), pings: [{ t0: now, t1: now, th: now }] }));
  send([]);
  const s = await startMetrics({ target: phone, appId: 'a.b', starters: fake(), lab, launchMs: 1500 });
  try {
    setTimeout(() => send(launchEvents), 80);
    assert.equal(Math.round((await s.launched(now)) - now), 400);
    assert.equal(Math.round((await s.launched(now, { full: 'home.lcp' })) - now), 900);
    await assert.rejects(s.launched(now, { full: 'typo.lcp' }), /did not report 'typo\.lcp' in time.*first screen/);
    await assert.rejects(s.launched(now + 5000), /did not report its start.*autoInjectFCP/);
  } finally {
    await s.stop();
  }
});
