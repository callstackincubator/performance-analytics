import assert from 'node:assert/strict';
import { test } from 'node:test';
import { valueOf } from '../../../device-meta.ts';
import { LabIngest } from './ingest.ts';
import { LabSink } from './sink.ts';
import { cooldownProblem, profileExtras, summarizeThermal, thermalChangeLabel, thermalName, toDeviceState, waitForNominal, type LabWireState } from './state.ts';

const wire = (over: Partial<LabWireState> = {}): LabWireState => ({ id: 1, tag: 'before', tm: 10, thermal: 1, lowPower: false, batteryLevel: 0.8, batteryState: 'unplugged', brightness: 0.4, availMemBytes: 2097152000, physMemBytes: 8589934592, maxFps: 120, network: 'wifi', reduceMotion: false, idleTimerDisabled: true, ...over });

test('toDeviceState: every iOS reading, units converted; temperatures and caps say why they are missing', () => {
  const s = toDeviceState(wire(), 't');
  assert.equal(valueOf(s.thermalStatus), 1);
  assert.equal(valueOf(s.lowPower), 'off');
  assert.equal(valueOf(s.batteryLevel), 80);
  assert.equal(valueOf(s.charging), 'unplugged');
  assert.equal(valueOf(s.brightness), 40);
  assert.equal(valueOf(s.availableMemoryMb), 2000);
  assert.equal(valueOf(s.network), 'wifi');
  assert.equal(valueOf(s.reduceMotion), 'off');
  assert.equal(valueOf(s.screenAwake), 'on');
  assert.match((s.skinC as { unavailable: string }).unavailable, /not readable on iOS/);
  assert.match((s.cpuCaps as { unavailable: string }).unavailable, /not readable on iOS/);
  const x = profileExtras(wire());
  assert.equal(valueOf(x.ramMb), 8192);
  assert.equal(valueOf(x.maxFps), 120);
});

test('toDeviceState: absent or unknown readings are unavailable, never a made-up value', () => {
  const s = toDeviceState({ id: 1, tag: 'before', tm: 1, thermal: -1, batteryState: 'unknown', network: 'unknown' }, 't');
  for (const r of [s.thermalStatus, s.batteryLevel, s.charging, s.lowPower, s.brightness, s.availableMemoryMb, s.network, s.reduceMotion, s.screenAwake]) assert.ok(r && 'unavailable' in r);
  assert.ok('unavailable' in profileExtras(undefined).ramMb);
});

const ev = (at: number, from: string, to: string) => ({ name: 'app.thermal', kind: 'native', tm: at, at, detail: { from, to }, epoch: 1 });
const w = (n: number, t0: number, t1: number, phase: 'warmup' | 'measured' = 'measured') => ({ measure: 'list', n, phase, t0, t1 });

test('thermal changes land in the iteration window they fell in, else between iterations; worst includes snapshots', () => {
  const t = summarizeThermal([ev(150, 'nominal', 'fair'), ev(500, 'fair', 'serious'), { ...ev(1, 'x', 'y'), name: 'app.fcp' }], [w(0, 100, 200, 'warmup'), w(1, 300, 400)], [wire({ thermal: 0 })]);
  assert.equal(t?.worst, 'serious');
  assert.deepEqual(t?.changes, [
    { from: 'nominal', to: 'fair', measure: 'list', iteration: 0, phase: 'warmup', during: 'iteration' },
    { from: 'fair', to: 'serious', during: 'between iterations' },
  ]);
  assert.equal(thermalChangeLabel(t!.changes[0]), 'nominal→fair in measure `list` iteration 0 (warmup)');
  assert.equal(thermalChangeLabel(t!.changes[1]), 'fair→serious in between iterations');
});

test('thermal summary: no change still reports the worst snapshot; nothing at all is undefined', () => {
  assert.deepEqual(summarizeThermal([], [], [wire({ thermal: 1 }), wire({ thermal: 0, tag: 'after' })]), { worst: 'fair', changes: [] });
  assert.equal(summarizeThermal([], [], []), undefined);
  assert.equal(thermalName(9), 'unknown');
});

/** A fake clock: sleeping advances it; `values` is the thermal state by elapsed ms. */
function clock(thermalAt: (ms: number) => number | undefined) {
  let t = 1000;
  const log: string[] = [];
  return {
    log,
    deps: {
      now: () => t,
      sleep: async (ms: number) => { t += ms; },
      read: () => { const v = thermalAt(t - 1000); return v === undefined ? undefined : { value: v, at: t }; },
      progress: (m: string) => log.push(m),
      pollMs: 500,
      progressMs: 10_000,
    },
  };
}

test('cooldown: already nominal waits nothing', async () => {
  const c = clock(() => 0);
  const r = await waitForNominal(120_000, c.deps);
  assert.deepEqual(r, { timeoutMs: 120_000, outcome: 'nominal-at-start', startState: 'nominal', endState: 'nominal', waitedMs: 0 });
});

test('cooldown: waits for fair to drop to nominal, records start, wait and end, reports progress', async () => {
  const c = clock((ms) => (ms < 25_000 ? 1 : 0));
  const r = await waitForNominal(120_000, c.deps);
  assert.equal(r.outcome, 'cooled');
  assert.equal(r.startState, 'fair');
  assert.equal(r.endState, 'nominal');
  assert.equal(r.waitedMs, 25_000);
  assert.equal(c.log.length, 2, 'progress at 10 s and 20 s');
  assert.equal(cooldownProblem(r), undefined);
});

test('cooldown: times out at the limit, ending in the state it never left; the problem names both states', async () => {
  const c = clock((ms) => (ms < 5000 ? 2 : 1));
  const r = await waitForNominal(30_000, c.deps);
  assert.equal(r.outcome, 'timed-out');
  assert.deepEqual([r.startState, r.endState], ['serious', 'fair']);
  assert.ok(r.waitedMs >= 30_000);
  assert.match(cooldownProblem(r)!, /timed out after 30 s \(30 s allowed\).*serious when waiting started and fair when measuring began/);
});

test('cooldown: no thermal reading (or a stale one) is unreadable, not nominal', async () => {
  const none = await waitForNominal(60_000, clock(() => undefined).deps);
  assert.equal(none.outcome, 'unreadable');
  assert.ok(none.waitedMs <= 6000, 'gives up after the short first-reading wait');
  assert.match(cooldownProblem(none)!, /could not read the thermal state/);
  const c = clock(() => 0);
  const stale = await waitForNominal(60_000, { ...c.deps, read: () => ({ value: 0, at: c.deps.now() - 10_000 }) });
  assert.equal(stale.outcome, 'unreadable');
});

test('ingest: the thermal reading and states of a batch are kept; states are found by command id', () => {
  const ing = new LabIngest(0);
  assert.equal(ing.latestThermal(), undefined);
  ing.push({ v: 2, thermal: 1, samples: [] }, 50);
  ing.push({ v: 2, thermal: 0, states: [wire({ id: 3, tag: 'after', tm: 30 }), wire({ id: 2, tag: 'before', tm: 20 })] }, 80);
  assert.deepEqual(ing.latestThermal(), { value: 0, at: 80 });
  assert.equal(ing.stateFor(2)?.tag, 'before');
  assert.equal(ing.stateFor(9), undefined);
  assert.deepEqual(ing.states().map((s) => s.id), [2, 3]);
});

test('sink.snapshot: sends a snapshot command over the control channel and returns the state the app posts for that id', async () => {
  const sink = new LabSink();
  const port = await sink.listen(0);
  const base = `http://127.0.0.1:${port}`;
  let stop = false;
  const cmds: unknown[] = [];
  void (async () => {
    let ack: number | undefined;
    while (!stop) {
      let c: { id: number; cmd: string; tag?: string };
      try { c = (await (await fetch(`${base}/lab/control${ack ? `?ack=${ack}` : ''}`)).json()) as typeof c; } catch { await new Promise((r) => setTimeout(r, 20)); continue; }
      ack = c.cmd === 'noop' ? undefined : c.id;
      if (c.cmd === 'snapshot') { cmds.push(c); await fetch(`${base}/lab/samples`, { method: 'POST', body: JSON.stringify({ v: 2, thermal: 1, states: [wire({ id: c.id, tag: c.tag! })] }) }); }
    }
  })();
  try {
    const s = await sink.snapshot('before');
    assert.equal(s?.tag, 'before');
    assert.equal(s?.thermal, 1);
    assert.equal(cmds.length, 1);
    assert.equal((await sink.snapshot('after'))?.tag, 'after');
  } finally {
    stop = true;
    await sink.close();
  }
});

test('sink.snapshot: an app without a control connection (an SDK before snapshots) gives undefined, not a hang', async () => {
  const sink = new LabSink();
  await sink.listen(0);
  try {
    assert.equal(await sink.snapshot('before', 200), undefined);
  } finally {
    await sink.close();
  }
});
