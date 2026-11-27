import test from 'node:test';
import assert from 'node:assert/strict';
import { deviceStarters, startMetrics, type Starters } from './session.ts';
import type { Monitor, MetricsTarget } from './types.ts';

const MB = 1024 * 1024;
type Hooks = { cpu?: (s: { deviceUs: number; cpuTimeUs: number; memoryBytes: number }) => void; fps?: (r: { fps: number | null; interval: number; recordedAt: number }) => void; stops: number };

function fake(hooks: Hooks, overrides: Partial<Starters> = {}): Starters {
  const monitor = (): Monitor => ({ closed: new Promise(() => {}), stop: async () => { hooks.stops++; } });
  return {
    pid: async () => 100,
    cpu: async (_t, _pid, _s, on) => { hooks.cpu = on; return monitor(); },
    fps: async (_t, _s, on) => { hooks.fps = on as Hooks['fps']; return monitor(); },
    ...overrides,
  };
}
const sim: MetricsTarget = { platform: 'ios', kind: 'simulator', id: 'U' };
const phone: MetricsTarget = { platform: 'android', kind: 'device', id: 'P' };
const iphone: MetricsTarget = { platform: 'ios', kind: 'device', id: 'P' };

test('mark is synchronous and window reduces samples that already arrived', async () => {
  const hooks: Hooks = { stops: 0 };
  const s = await startMetrics({ target: sim, appId: 'a.b', starters: fake(hooks), lateMs: 50 });
  assert.equal(s.fpsAvailable, false);
  assert.equal(typeof s.mark(), 'number');
  hooks.cpu!({ deviceUs: 0, cpuTimeUs: 0, memoryBytes: 10 * MB });
  await new Promise((r) => setTimeout(r, 2));
  const t0 = s.mark(); // the first sample is at or before t0
  await new Promise((r) => setTimeout(r, 5));
  const t1 = s.mark();
  hooks.cpu!({ deviceUs: 1_000_000, cpuTimeUs: 250_000, memoryBytes: 20 * MB }); // at >= t1
  const r = await s.window(t0, t1);
  assert.equal(r.cpu, 25);
  assert.equal(r.fps, null);
  await s.stop();
  assert.equal(hooks.stops, 1);
});

test('window waits for a late sample instead of failing, then gives up with a gap', async () => {
  const hooks: Hooks = { stops: 0 };
  const s = await startMetrics({ target: sim, appId: 'a.b', starters: fake(hooks), lateMs: 80 });
  hooks.cpu!({ deviceUs: 0, cpuTimeUs: 0, memoryBytes: MB });
  const t0 = s.mark() + 1;
  await new Promise((r) => setTimeout(r, 2));
  const t1 = s.mark();
  const started = performance.now();
  const pending = s.window(t0, t1);
  setTimeout(() => hooks.cpu!({ deviceUs: 500_000, cpuTimeUs: 100_000, memoryBytes: MB }), 20);
  const r = await pending;
  assert.ok(performance.now() - started < 70, 'resolved when the late sample arrived, not at the timeout');
  assert.equal(r.cpu, 20);
  const t2 = s.mark() + 1000;
  const late = await s.window(t2, t2 + 1);
  assert.match(late.gap ?? '', /timed out/);
  await s.stop();
});

test('windows started early resolve correctly when awaited after later samples arrived', async () => {
  const hooks: Hooks = { stops: 0 };
  const s = await startMetrics({ target: sim, appId: 'a.b', starters: fake(hooks), lateMs: 2000 });
  hooks.cpu!({ deviceUs: 0, cpuTimeUs: 0, memoryBytes: 10 * MB });
  await new Promise((r) => setTimeout(r, 2));
  const a0 = s.mark();
  await new Promise((r) => setTimeout(r, 5));
  const a1 = s.mark();
  const first = s.window(a0, a1); // not awaited: no sample >= a1 yet
  await new Promise((r) => setTimeout(r, 2));
  hooks.cpu!({ deviceUs: 1_000_000, cpuTimeUs: 250_000, memoryBytes: 20 * MB }); // closes window 1
  await new Promise((r) => setTimeout(r, 2));
  const b0 = s.mark();
  await new Promise((r) => setTimeout(r, 5));
  const b1 = s.mark();
  const second = s.window(b0, b1);
  hooks.cpu!({ deviceUs: 2_000_000, cpuTimeUs: 750_000, memoryBytes: 30 * MB }); // closes window 2
  await new Promise((r) => setTimeout(r, 20)); // both windows settled long before they are read
  const [r1, r2] = await Promise.all([first, second]);
  assert.equal(r1.gap, undefined);
  assert.equal(r2.gap, undefined);
  assert.equal(r1.cpu, 25);
  assert.equal(r2.cpu, 50);
  await s.stop();
});

test('fps is only collected on a physical device and late revisions replace their bucket', async () => {
  const hooks: Hooks = { stops: 0 };
  const s = await startMetrics({ target: phone, appId: 'a.b', starters: fake(hooks), lateMs: 50 });
  assert.equal(s.fpsAvailable, true);
  assert.deepEqual(s.sources, ['proc', 'perfetto']);
  const now = performance.now() / 1000;
  hooks.cpu!({ deviceUs: 0, cpuTimeUs: 0, memoryBytes: MB });
  hooks.fps!({ fps: 10, interval: 1, recordedAt: now + 1 });
  hooks.fps!({ fps: 60, interval: 1, recordedAt: now + 1 }); // same recordedAt (key) → replaces
  const r = await s.window((now + 0.5) * 1000, (now + 0.9) * 1000);
  assert.equal(r.fps, 60);
  await s.stop();
});

test('iOS has no fps collector, even on a physical iPhone (jank comes from the lab stream)', async () => {
  const hooks: Hooks = { stops: 0 };
  const s = await startMetrics({ target: iphone, appId: 'a.b', starters: fake(hooks), lateMs: 50 });
  assert.equal(s.fpsAvailable, false);
  assert.deepEqual(s.sources, ['proc']);
  await s.stop();
  await assert.rejects(deviceStarters.fps(iphone, new AbortController().signal, () => {}), /no FPS collector/);
});

test('a start failure stops what started and explains the fix', async () => {
  const hooks: Hooks = { stops: 0 };
  const starters = fake(hooks, { fps: async () => { throw new Error('no helper'); } });
  await assert.rejects(startMetrics({ target: phone, appId: 'a.b', starters }), /could not start the metrics collectors: no helper.*adb devices/);
  assert.equal(hooks.stops, 1);
});

test('a missing app process is reported', async () => {
  const hooks: Hooks = { stops: 0 };
  const starters = fake(hooks, { pid: async () => undefined });
  await assert.rejects(startMetrics({ target: sim, appId: 'a.b', starters }), /not running/);
});

test('settled is a no-op without a frame counter (iOS) and waits for quiet with one (Android)', async () => {
  const hooks: Hooks = { stops: 0 };
  const ios = await startMetrics({ target: sim, appId: 'a.b', starters: fake(hooks) });
  assert.equal(await ios.settled(123), 123);
  await ios.stop();
  const start = performance.now();
  const android = await startMetrics({
    target: { platform: 'android', kind: 'emulator', id: 'emulator-5554' } as MetricsTarget,
    appId: 'a.b',
    starters: fake(hooks, { frames: () => async () => Math.floor(Math.min(performance.now() - start, 60) / 10) }),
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
    pid: async () => 100,
    cpu: async (_t, _pid, sig) => { signal = sig; return { closed: new Promise(() => {}), stop: async () => { await new Promise((r) => setTimeout(r, 5)); abortedDuringStop = signal.aborted; } }; },
    fps: async () => ({ closed: new Promise(() => {}), stop: async () => {} }),
  };
  const s = await startMetrics({ target: sim, appId: 'a.b', starters });
  await s.stop();
  assert.equal(abortedDuringStop, false);
  assert.equal(signal.aborted, true);
});
