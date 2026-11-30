import test from 'node:test';
import assert from 'node:assert/strict';
import { deviceStarters, startMetrics, type Starters } from './session.ts';
import { LabSink } from './lab/sink.ts';
import type { Monitor, MetricsTarget } from './types.ts';

const MB = 1024 * 1024;
/** Sample times far from the host's now, so the sink's own request times never land inside a test window (that reads as a network leak). */
const FAR = 60_000;
type Hooks = { fps?: (r: { fps: number | null; interval: number; recordedAt: number }) => void; stops: number };
type Wire = { seq: number; tm: number; cpuMs?: number; cpuTicks?: number; memBytes: number };

function fake(hooks: Hooks, overrides: Partial<Starters> = {}): Starters {
  const monitor = (): Monitor => ({ closed: new Promise(() => {}), stop: async () => { hooks.stops++; } });
  return {
    fps: async (_t, _s, on) => { hooks.fps = on as Hooks['fps']; return monitor(); },
    ...overrides,
  };
}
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
  const s = await startMetrics({ target: emulator, appId: 'a.b', starters: fake({ stops: 0 }), lab: sinkWith(samples), lateMs: 50 });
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
  const s = await startMetrics({ target: phone, appId: 'a.b', starters: fake({ stops: 0 }), lab: sinkWith(samples, { clkTck: 250 }), lateMs: 50 });
  try {
    const r = await s.window(FAR + 100, FAR + 600);
    assert.equal(r.cpu, 40);
  } finally {
    await s.stop();
  }
});

test('a window past the newest sample waits, then gives up with a gap', async () => {
  const s = await startMetrics({ target: phone, appId: 'a.b', starters: fake({ stops: 0 }), lab: sinkWith(ticks(5, MB)), lateMs: 60 });
  try {
    const late = await s.window(60_000, 61_000);
    assert.match(late.gap ?? '', /timed out/);
  } finally {
    await s.stop();
  }
});

test('fps is only collected on a physical Android device and late revisions replace their bucket', async () => {
  const hooks: Hooks = { stops: 0 };
  const s = await startMetrics({ target: phone, appId: 'a.b', starters: fake(hooks), lab: sinkWith(ticks(30, MB)), lateMs: 50 });
  try {
    assert.equal(s.fpsAvailable, true);
    assert.deepEqual(s.sources, ['perfkit-lab', 'perfetto']);
    hooks.fps!({ fps: 10, interval: 1, recordedAt: 1.5 });
    hooks.fps!({ fps: 60, interval: 1, recordedAt: 1.5 }); // same recordedAt (key) → replaces
    const r = await s.window(1000, 1900);
    assert.equal(r.fps, 60);
  } finally {
    await s.stop();
  }
});

test('an emulator has no fps; iOS has no fps collector, even on a physical iPhone', async () => {
  const hooks: Hooks = { stops: 0 };
  const e = await startMetrics({ target: emulator, appId: 'a.b', starters: fake(hooks), lab: sinkWith(ticks(3, MB)) });
  assert.equal(e.fpsAvailable, false);
  await e.stop();
  const s = await startMetrics({ target: iphone, appId: 'a.b', starters: fake(hooks), lab: sinkWith(ticks(3, MB)) });
  assert.equal(s.fpsAvailable, false);
  assert.deepEqual(s.sources, ['perfkit-lab']);
  await s.stop();
  await assert.rejects(deviceStarters.fps(iphone, new AbortController().signal, () => {}), /no FPS collector/);
});

test('Android reports no frames or display from the lab stream (those are Android events, not here yet)', async () => {
  const s = await startMetrics({ target: phone, appId: 'a.b', starters: fake({ stops: 0 }), lab: sinkWith(ticks(20, MB)), lateMs: 50 });
  try {
    const r = await s.window(500, 1500, { initial: 'x' });
    assert.equal(r.frames, undefined);
    assert.equal(r.display?.note, undefined);
  } finally {
    await s.stop();
  }
});

test('a start failure stops what started and explains the fix', async () => {
  const hooks: Hooks = { stops: 0 };
  const starters = fake(hooks, { fps: async () => { throw new Error('no helper'); } });
  await assert.rejects(startMetrics({ target: phone, appId: 'a.b', starters, lab: sinkWith(ticks(3, MB)) }), /could not start the metrics collectors: no helper/);
});

test('no lab samples from the app: the error names the Android lab build and adb reverse', async () => {
  await assert.rejects(startMetrics({ target: phone, appId: 'a.b', starters: fake({ stops: 0 }), lab: new LabSink(), firstSampleMs: 30 }), /perfkit-cli build android.*adb reverse/s);
  await assert.rejects(startMetrics({ target: sim, appId: 'a.b', starters: fake({ stops: 0 }), lab: new LabSink(), firstSampleMs: 30 }), /perfkit-cli build ios/);
});

test('settled is a no-op without a frame counter (iOS) and waits for quiet with one (Android)', async () => {
  const hooks: Hooks = { stops: 0 };
  const ios = await startMetrics({ target: sim, appId: 'a.b', starters: fake(hooks), lab: sinkWith(ticks(3, MB)) });
  assert.equal(await ios.settled(123), 123);
  await ios.stop();
  const start = performance.now();
  const android = await startMetrics({
    target: emulator,
    appId: 'a.b',
    starters: fake(hooks, { frames: () => async () => Math.floor(Math.min(performance.now() - start, 60) / 10) }),
    lab: sinkWith(ticks(3, MB)),
    quiet: { quietMs: 40, pollMs: 5 },
  });
  const t1 = performance.now();
  const settled = await android.settled(t1);
  assert.ok(settled >= t1);
  await android.stop();
});

test('stop() lets monitors detach before the abort signal fires', async () => {
  let signal!: AbortSignal;
  let abortedDuringStop: boolean | undefined;
  const starters: Starters = {
    fps: async (_t, sig) => { signal = sig; return { closed: new Promise(() => {}), stop: async () => { await new Promise((r) => setTimeout(r, 5)); abortedDuringStop = signal.aborted; } }; },
  };
  const s = await startMetrics({ target: phone, appId: 'a.b', starters, lab: sinkWith(ticks(3, MB)) });
  await s.stop();
  assert.equal(abortedDuringStop, false);
  assert.equal(signal.aborted, true);
});
