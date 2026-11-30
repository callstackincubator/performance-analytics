import test from 'node:test';
import assert from 'node:assert/strict';
import { ANDROID_LAB_PORT, reverseLabSink } from './android-lab.ts';
import { LabSink } from './core/metrics/lab/sink.ts';

test('reverseLabSink maps the fixed device port to the sink port, and undoes it', () => {
  const calls: string[][] = [];
  const undo = reverseLabSink('R5CT', 51234, (a) => void calls.push(a));
  assert.deepEqual(calls[0], ['-s', 'R5CT', 'reverse', `tcp:${ANDROID_LAB_PORT}`, 'tcp:51234']);
  undo();
  assert.deepEqual(calls[1], ['-s', 'R5CT', 'reverse', '--remove', `tcp:${ANDROID_LAB_PORT}`]);
});

test('undo swallows a vanished device', () => {
  const undo = reverseLabSink('R5CT', 1, (a) => {
    if (a.includes('--remove')) throw new Error('device offline');
  });
  assert.doesNotThrow(undo);
});

test('the sink ingests an Android batch: cpuMs and memBytes feed the CPU samples; clkTck and readUs are kept', () => {
  const sink = new LabSink();
  const batch = {
    v: 2,
    clkTck: 100,
    readUs: 85.5,
    samples: [
      { seq: 1, tm: 1000, cpuTicks: 100, cpuMs: 1000, memBytes: 200 * 1024 * 1024 },
      { seq: 2, tm: 1100, cpuTicks: 105, cpuMs: 1050, memBytes: 201 * 1024 * 1024 },
    ],
    pings: [{ t0: 1000, t1: 1004, th: Date.now() }],
  };
  const r = sink.handle('/lab/samples', JSON.stringify(batch));
  assert.equal(r.status, 204);
  assert.equal(sink.ingest.sampleCount, 2);
  const cpu = sink.ingest.cpuSamples();
  assert.equal(cpu.length, 2);
  assert.equal(cpu[1].cpuTimeUs - cpu[0].cpuTimeUs, 50_000);
  assert.equal(cpu[1].memoryBytes, 201 * 1024 * 1024);
  assert.equal(sink.ingest.clkTck, 100);
  assert.equal(sink.ingest.lastReadUs, 85.5);
});
