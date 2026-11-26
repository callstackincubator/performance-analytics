import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { reduce } from '../reduce.ts';
import { ClockMap, LabIngest, type LabBatch } from './ingest.ts';
import { LabSink } from './sink.ts';
import { labSelected, labSupportProblem, lanAddress } from './support.ts';

const MiB = 1048576;
type Rec = { path: string; body: LabBatch };
/** Two launches of the app as the device sent them: 25 samples at 100 ms (tm 1_000_000..1_002_400), then a relaunch (seq restarts) with 10 more (tm 1_003_000..1_003_900). */
const recorded: Rec[] = JSON.parse(readFileSync(new URL('./fixtures/two-launches.json', import.meta.url), 'utf8'));
const replay = (): LabIngest => {
  const ing = new LabIngest(0); // host timeline = epoch ms
  recorded.forEach((r, i) => ing.push(r.body, 5_000_000 + i));
  return ing;
};
// Hand-worked clock: the rtt-20 ping gives offset 5_000_010 - 1_000_010 = 4_000_000; the rtt-60 ping (offset 4_000_025) is
// off by up to 30 ms and loses, so host = tm + 4_000_000 everywhere. cpuMs(k)=50k up to k=10 (500), then 500+60(k-10) (k=20: 1100).

test('clock: the lowest-RTT ping in reach wins, and the nearest one is used when none is in reach', () => {
  const c = new ClockMap(0, 1000);
  c.add({ t0: 0, t1: 100, th: 1050 }); // rtt 100, offset 1000
  c.add({ t0: 400, t1: 420, th: 1410 + 5 }); // rtt 20, mid 410, offset 1005
  assert.equal(c.toHost(300), 1305, 'both in reach: the rtt-20 ping (offset 1005)');
  assert.equal(c.toHost(9000), 10005, 'nothing within 1000 ms: the nearest ping');
  assert.equal(new ClockMap(0).toHost(5), undefined, 'no ping yet');
  const o = new ClockMap(1000);
  o.add({ t0: 0, t1: 0, th: 5000 });
  assert.equal(o.toHost(0), 4000, 'epoch ms is mapped onto the performance.now() timeline');
});

test('replayed fixtures: a window gives the hand-computed CPU and memory', () => {
  const ing = replay();
  const cpu = ing.cpuSamples();
  assert.equal(cpu.length, 35);
  assert.deepEqual(cpu[0], { at: 5_000_000, deviceUs: 1_000_000_000, cpuTimeUs: 0, memoryBytes: 50 * MiB, epoch: 1 });
  // window A: brackets tm 1_001_000 (k=10, cpu 500) and 1_002_000 (k=20, cpu 1100): 600 ms cpu over 1000 ms = 60 %; peak of k=11..19 is k=15
  const a = reduce(cpu, [], 5_001_050, 5_001_950);
  assert.equal(a.cpu, 60);
  assert.equal(a.memory, 60);
  assert.equal(a.windowMs, 1000);
  assert.equal(a.sampleCount, 11);
  // window C, second launch (epoch 2): k=30..37, 40 ms cpu per 100 ms step: 280 ms over 700 ms = 40 %
  const c = reduce(cpu, [], 5_003_050, 5_003_650);
  assert.equal(c.cpu, 40);
  assert.equal(c.memory, 40);
  assert.equal(c.windowMs, 700);
});

test('replayed fixtures keep the null semantics', () => {
  const cpu = replay().cpuSamples();
  assert.equal(reduce(cpu, [], 5_002_350, 5_003_250).cpu, null, 'epoch change: the window brackets the relaunch');
  assert.equal(reduce(cpu, [], 5_003_500, 5_004_500).cpu, null, 'no sample at or after t1');
  assert.equal(reduce(cpu, [], 4_990_000, 5_000_500).cpu, null, 'no sample at or before t0');
  assert.equal(reduce(cpu, [], 5_002_350, 5_003_250).memory, 50, 'memory still reads the samples inside');
  assert.equal(new Set(cpu.map((s) => s.epoch)).size, 2);
});

test('a counter regression inside one launch gives null CPU', () => {
  const ing = new LabIngest(0);
  ing.push({ v: 1, pings: [{ t0: 0, t1: 10, th: 1005 }], samples: [{ seq: 1, tm: 0, cpuMs: 900, memBytes: MiB }, { seq: 2, tm: 100, cpuMs: 10, memBytes: MiB }] }, 0);
  assert.equal(reduce(ing.cpuSamples(), [], 50, 60).cpu, null);
});

test('samples without cpuMs or memBytes are dropped; a new seq run or backwards tm starts a new epoch', () => {
  const ing = new LabIngest(0);
  ing.push({ v: 1, pings: [{ t0: 0, t1: 0, th: 0 }], samples: [{ seq: 1, tm: 0, memBytes: 1 }, { seq: 2, tm: 100, cpuMs: 1, memBytes: 1 }, { seq: 3, tm: 200, cpuMs: 2, memBytes: 1 }, { seq: 1, tm: 300, cpuMs: 0, memBytes: 1 }, { seq: 2, tm: 250, cpuMs: 1, memBytes: 1 }] }, 0);
  assert.deepEqual(ing.cpuSamples().map((s) => [s.at, s.epoch]), [[100, 1], [200, 1], [300, 2], [250, 3]]);
});

test('sink: ping reply carries host time and the sticky hold; samples are ingested; bad bodies are refused', () => {
  const sink = new LabSink({ epochNow: () => 7777.5, origin: 0 });
  assert.deepEqual(JSON.parse(sink.handle('/lab/ping', '{}').body!), { th: 7777.5 });
  sink.setHold(2500);
  assert.deepEqual(JSON.parse(sink.handle('/lab/ping', '{}').body!), { th: 7777.5, hold: 2500 });
  sink.setHold(10 ** 9);
  assert.equal(sink.hold, 60_000, 'capped like the device caps it');
  assert.equal(sink.handle('/lab/samples', JSON.stringify(recorded[0].body)).status, 204);
  assert.equal(sink.ingest.sampleCount, 12);
  assert.equal(sink.handle('/lab/samples', '{nope').status, 400);
  assert.equal(sink.handle('/lab/samples', '{"v":2}').status, 400);
  assert.equal(sink.handle('/other', '').status, 404);
});

test('sink: openWindow waits for the hold reply and the device going quiet, then reuses a hold with enough left', async () => {
  const sink = new LabSink();
  sink.setHold(1500);
  const t = performance.now();
  const opened = sink.openWindow(500, 3000);
  // a burst of pings 20 ms apart, then silence
  for (let i = 0; i < 4; i++) setTimeout(() => sink.handle('/lab/ping', '{}'), 30 + i * 20);
  const w = await opened;
  assert.ok(performance.now() - t >= 90 + 100, 'resolved only after the quiet period');
  assert.ok(Math.abs(w.end - w.start - 1500) < 1);
  const t2 = performance.now();
  assert.equal(await sink.openWindow(500), w, 'running hold has >= 500 ms left: reused without waiting');
  assert.ok(performance.now() - t2 < 50);
  assert.equal(sink.ioDuring(w.start - 1, w.start + 1), true);
  assert.equal(sink.ioDuring(w.start + 1, w.start + 1000), false, 'quiet after the hold started');
});

test('sink: openWindow times out with a clear error when the device never answers', async () => {
  const sink = new LabSink();
  sink.setHold(1000);
  await assert.rejects(sink.openWindow(100, 150), /did not start a lab hold/);
});

test('sink: serves the protocol over HTTP', async () => {
  const sink = new LabSink();
  const port = await sink.listen(0);
  try {
    const ping = await fetch(`http://127.0.0.1:${port}/lab/ping`, { method: 'POST', body: '{}' });
    assert.equal(typeof ((await ping.json()) as { th: number }).th, 'number');
    const post = await fetch(`http://127.0.0.1:${port}/lab/samples`, { method: 'POST', body: JSON.stringify(recorded[2].body) });
    assert.equal(post.status, 204);
    assert.equal(sink.ingest.sampleCount, 10);
    await sink.waitForSamples(100);
  } finally {
    await sink.close();
  }
});

test('support: selection env, LAN address choice, and the SDK capability check', () => {
  assert.equal(labSelected({ PERFKIT_METRICS: 'lab' }), true);
  assert.equal(labSelected({}), false);
  const nic = (address: string, internal = false) => [{ address, family: 'IPv4' as const, internal, netmask: '', mac: '', cidr: null }];
  assert.equal(lanAddress({ lo0: nic('127.0.0.1', true), utun3: nic('10.8.0.2'), en0: nic('192.168.1.20') }), '192.168.1.20', 'en0 first');
  assert.equal(lanAddress({ lo0: nic('127.0.0.1', true), en5: nic('10.0.0.4') }), '10.0.0.4');
  assert.equal(lanAddress({ lo0: nic('127.0.0.1', true) }), undefined);
  assert.match(labSupportProblem('/nonexistent-project') ?? '', /not installed/);
});

/** A fake app: long-polls /lab/control like the SDK does, acks by re-arming, and answers `close` with a drain batch. */
function fakeApp(port: number, opts: { onCmd?: (c: { id: number; cmd: string; maxMs?: number }) => void } = {}) {
  let stop = false;
  const base = `http://127.0.0.1:${port}`;
  const loop = async () => {
    let ack: number | undefined;
    while (!stop) {
      let c: { id: number; cmd: string; maxMs?: number };
      try {
        const r = await fetch(`${base}/lab/control${ack ? `?ack=${ack}` : ''}`);
        c = (await r.json()) as typeof c;
      } catch {
        await new Promise((r) => setTimeout(r, 20)); // reconnect after a drop
        continue;
      }
      ack = c.cmd === 'noop' ? undefined : c.id;
      if (c.cmd !== 'noop') opts.onCmd?.(c);
      if (c.cmd === 'close') void fetch(`${base}/lab/samples`, { method: 'POST', body: JSON.stringify({ v: 1, drain: c.id, pings: [{ t0: 0, t1: 1, th: 5 }] }) });
    }
  };
  void loop();
  return { stop: () => { stop = true; } };
}

test('control: open is confirmed by the next control request before beginControlled returns; close waits for the drain', async () => {
  const sink = new LabSink();
  const port = await sink.listen(0);
  const seen: string[] = [];
  const app = fakeApp(port, { onCmd: (c) => seen.push(`${c.cmd}${c.maxMs ? `:${c.maxMs}` : ''}`) });
  try {
    sink.setHold(3000); // a leftover sticky hold must be cleared once the control channel is in use
    assert.equal(await sink.beginControlled(12_000), true);
    assert.equal(sink.hold, 0);
    assert.deepEqual(seen, ['open:12000']);
    const w0 = performance.now();
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(sink.ioDuring(w0, performance.now()), false, 'an open window has no traffic: the idle poll stays quiet');
    assert.equal(await sink.endControlled(), true);
    assert.deepEqual(seen, ['open:12000', 'close']);
    // a second window works the same way
    assert.equal(await sink.beginControlled(5000), true);
    assert.equal(await sink.endControlled(), true);
  } finally {
    app.stop();
    await sink.close();
  }
});

test('control: no control connection means beginControlled is false (sticky-hold fallback)', async () => {
  const sink = new LabSink();
  await sink.listen(0);
  try {
    const t = performance.now();
    assert.equal(await sink.beginControlled(1000), false);
    assert.ok(performance.now() - t < 2500, 'waits only briefly for a first connection');
    const t2 = performance.now();
    assert.equal(await sink.beginControlled(1000), false);
    assert.ok(performance.now() - t2 < 50, 'and only once');
  } finally {
    await sink.close();
  }
});

test('control: an app that never acks gets the open withdrawn and the caller falls back', async () => {
  const sink = new LabSink();
  const port = await sink.listen(0);
  // reads the command but never re-arms with an ack
  const p = sink.beginControlled(1000, 100);
  const got = await fetch(`http://127.0.0.1:${port}/lab/control`).then((x) => x.json()) as { cmd: string };
  assert.equal(got.cmd, 'open');
  assert.equal(await p, false);
  await sink.close();
});

test('control: a dropped connection reconnects and still gets the next command', async () => {
  const sink = new LabSink();
  const port = await sink.listen(0);
  const app = fakeApp(port);
  try {
    assert.equal(await sink.beginControlled(1000), true);
    assert.equal(await sink.endControlled(), true);
    // a second poller (a reconnect) replaces the first one, which is answered with a no-op
    const noop = await fetch(`http://127.0.0.1:${port}/lab/control`).then((x) => x.json()) as { cmd: string };
    assert.ok(['noop', 'open', 'close'].includes(noop.cmd));
    assert.equal(await sink.beginControlled(1000), true);
    assert.equal(await sink.endControlled(), true);
  } finally {
    app.stop();
    await sink.close();
  }
});

test('control: traffic inside an open window is flagged as a leak', async () => {
  const sink = new LabSink();
  const port = await sink.listen(0);
  const app = fakeApp(port);
  try {
    assert.equal(await sink.beginControlled(5000), true);
    const t0 = performance.now();
    sink.handle('/lab/ping', '{}'); // the app wakes up mid-window
    assert.equal(sink.ioDuring(t0 - 1, performance.now() + 1), true);
  } finally {
    app.stop();
    await sink.close();
  }
});
