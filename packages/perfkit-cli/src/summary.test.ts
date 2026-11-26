import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PerfReport } from './report.ts';
import { renderCliSummary, supportsColor } from './summary.ts';

const report = {
  title: 't', startedAt: '', durationMs: 1500, status: 'failed', error: 'budgets: x', device: 'iPhone 17', build: 'release', fakeMetrics: ['initialDisplay', 'fullDisplay'], metricSources: ['proc'], fpsScope: 'device', fpsAvailable: false,
  iterations: { warmup: 1, measured: 2 }, setup: { steps: [] },
  mocks: [{ route: 'GET /users', kind: 'generate', input: 'User', file: 'f', hash: 'abcdef123456', status: 'reused', generateMs: 0, items: 900 }],
  measures: [{
    name: 'open', iterations: [{ phase: 'warmup' }, { phase: 'measured' }, { phase: 'measured' }],
    aggregate: { fullDisplay: { p50: 480, p95: 900 }, cpu: { p50: 5, p95: 7 } },
    budgets: [{ metric: 'fullDisplay', stat: 'p95', limit: 800, actual: 900, pass: false }, { metric: 'fullDisplay', stat: 'p50', limit: 500, actual: 480, pass: true }],
  }],
} as unknown as PerfReport;

test('plain summary has ✓/✗ marks, aligned columns and no escape codes', () => {
  const out = renderCliSummary(report, { color: false });
  assert.ok(!out.includes('\x1b'));
  assert.match(out, /✗ fullDisplay\.p95 <= 800 +900/);
  assert.match(out, /✓ fullDisplay\.p50 <= 500 +480/);
  assert.match(out, /fullDisplay \(FAKE\) {2}480 {2}900/);
});

test('colour output carries escape codes', () => {
  assert.ok(renderCliSummary(report, { color: true }).includes('\x1b[31m'));
});

test('supportsColor honours NO_COLOR, FORCE_COLOR and TTY', () => {
  assert.equal(supportsColor({ NO_COLOR: '1' }, true), false);
  assert.equal(supportsColor({}, false), false);
  assert.equal(supportsColor({}, true), true);
  assert.equal(supportsColor({ FORCE_COLOR: '1' }, false), true);
  assert.equal(supportsColor({ NO_COLOR: '1', FORCE_COLOR: '1' }, true), false);
});
