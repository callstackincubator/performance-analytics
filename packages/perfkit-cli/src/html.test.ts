import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderHtml } from './html.ts';
import type { PerfReport } from './report.ts';

const phase = { pass: true, ms: 5, steps: [] };
const mk = (title: string, status: 'passed' | 'failed') =>
  ({
    title, startedAt: 'now', durationMs: 1000, status, device: 'iPhone 17', build: 'release', fakeMetrics: ['initialDisplay', 'fullDisplay'], metricSources: ['proc'], fpsScope: 'device', fpsAvailable: false,
    iterations: { warmup: 1, measured: 1 }, setup: { steps: [] }, mocks: [],
    measures: [{ name: 'm<x>', iterations: [
      { n: 0, phase: 'warmup', run: phase, reset: phase, ready: null, metrics: { initialDisplay: 1, fullDisplay: 2, cpu: 3, memory: 4, fps: null } },
      { n: 1, phase: 'measured', run: phase, reset: phase, ready: null, metrics: { initialDisplay: 1, fullDisplay: 2, cpu: 3, memory: 4, fps: null } },
    ], aggregate: { fullDisplay: { p50: 2, p95: 2 } }, budgets: [{ metric: 'fullDisplay', stat: 'p95', limit: 1, actual: 2, pass: false }] }],
  }) as unknown as PerfReport;

test('html is self-contained with per-test cards, filters, phases and escaping', () => {
  const html = renderHtml([mk('a', 'passed'), mk('b', 'failed')]);
  assert.equal((html.match(/<section class="card"/g) ?? []).length, 2);
  assert.match(html, /data-status="failed"/);
  assert.match(html, /data-phase="warmup"/);
  assert.match(html, /id="f-test"/);
  assert.match(html, /id="f-phase"/);
  assert.doesNotMatch(html, /(src|href)="https?:/);
  assert.ok(html.includes('m&lt;x&gt;'));
});
