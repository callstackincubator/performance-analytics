import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { createMeasurements } from '../src/measurements.ts';

function setup(isEnabled = () => true) {
  const events = [];
  const sdk = {
    recordMetric(name, timestampMs, values, labels) {
      events.push({ name, timestampMs, values: { ...values }, labels });
    },
  };
  const { record, onRender } = createMeasurements(sdk, isEnabled);
  return { events, record, onRender };
}

test('one event carries its values, units, labels and outcome together', () => {
  const { events, record } = setup();
  const dimensions = Object.freeze({ direction: 'incoming' });
  const start = Date.now();
  const accepted = record('call.summary', {
    metrics: {
      callMs: { value: 123.5, unit: 'ms' },
      videoStallsCount: { value: 0, unit: 'count' },
    },
    dimensions,
    outcome: 'failure',
  });
  const end = Date.now();
  assert.equal(accepted, true);
  assert.equal(events.length, 1);
  const [event] = events;
  assert.equal(event.name, 'call.summary');
  assert.ok(event.timestampMs >= start && event.timestampMs <= end);
  assert.deepEqual(event.values, { callMs: 123.5, videoStallsCount: 0 });
  assert.deepEqual(event.labels, {
    'direction': 'incoming',
    'unit.callMs': 'ms',
    'unit.videoStallsCount': 'count',
    'outcome': 'failure',
  });
});

test('invalid fields reject the whole event before it crosses the bridge', () => {
  const { events, record } = setup();
  const readyMs = { value: 100, unit: 'ms' };
  const metrics = { readyMs };
  const invalid = [
    { metrics: {} },
    { metrics: { readyMs, extra: { value: NaN, unit: 'ms' } } },
    { metrics: { readyMs, extra: { value: Infinity, unit: 'ms' } } },
    { metrics: { readyMs, extra: { value: 1, unit: ' ' } } },
    { metrics: { '': readyMs } },
    { metrics: { performanceDurationMs: readyMs } },
    { metrics: { performanceStartTimeMs: readyMs } },
    { metrics, dimensions: { entryName: 'override' } },
    { metrics, dimensions: { entryType: 'override' } },
    { metrics, dimensions: { outcome: 'success' } },
    { metrics, dimensions: { 'unit.other': 's' } },
    { metrics, dimensions: { source: 123 } },
    { metrics, outcome: 'invalid' },
  ];
  for (const event of invalid) {
    const accepted = record('chat.sync', event);
    assert.equal(accepted, false);
  }
  const blank = record(' ', { metrics });
  assert.equal(blank, false);
  assert.equal(events.length, 0);
});

test('the React profiler keeps commits separate and reports render time', () => {
  const { events, onRender } = setup();
  onRender('Chat', 'mount', 8, 8, 100, 120);
  onRender('Chat', 'update', 2, 9, 130, 134);
  assert.equal(events.length, 2);
  assert.equal(events[0].labels.phase, 'mount');
  const update = events[1];
  assert.equal(update.name, 'react.render');
  assert.deepEqual(update.labels, {
    'component': 'Chat',
    'phase': 'update',
    'unit.actualDurationMs': 'ms',
    'unit.baseDurationMs': 'ms',
  });
  assert.deepEqual(update.values, { actualDurationMs: 2, baseDurationMs: 9 });
});

test('withdrawal also stops profiler measurements until consent returns', () => {
  let enabled = true;
  const { events, record, onRender } = setup(() => enabled);
  const event = { metrics: { ready: { value: 1, unit: 'ms' } } };
  record('before', event);
  enabled = false;
  const accepted = record('during', event);
  onRender('Chat', 'mount', 8, 8, 100, 120);
  enabled = true;
  record('after', event);
  const names = events.map((entry) => entry.name);
  assert.equal(accepted, false);
  assert.deepEqual(names, ['before', 'after']);
});
