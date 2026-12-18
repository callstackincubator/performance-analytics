import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderHtml } from './html.ts';
import { snapshotOf } from './history.ts';
import type { PerfReport } from './report.ts';

const phase = { pass: true, ms: 5, steps: [] };
const mk = (title: string, status: 'passed' | 'failed') =>
  ({
    title, startedAt: 'now', durationMs: 1000, status, device: 'iPhone 17', build: 'release', metricSources: ['proc'],
    iterations: { warmup: 1, measured: 1 }, setup: { steps: [] }, mocks: [],
    measures: [{ name: 'm<x>', iterations: [
      { n: 0, phase: 'warmup', run: phase, reset: phase, ready: null, metrics: { initialDisplay: 1, fullDisplay: 2, cpu: 3, memory: 4 } },
      { n: 1, phase: 'measured', run: phase, reset: phase, ready: null, metrics: { initialDisplay: 1, fullDisplay: 2, cpu: 3, memory: 4 } },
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

const withAgg = (title: string, startedAt: string, p50: number, device = 'iPhone 17') => {
  const r = mk(title, 'passed') as PerfReport;
  r.startedAt = startedAt;
  r.device = device;
  (r as { platform?: string }).platform = 'ios';
  r.measures[0].name = 'open';
  r.measures[0].aggregate = { initialDisplay: { p50: null, p95: null }, fullDisplay: { p50: null, p95: null }, cpu: { p50, p95: p50 + 1 }, cpuTime: { p50: null, p95: null }, memory: { p50: 100, p95: 120 }, jank: { p50: 1, p95: 2 }, hitch: { p50: 1, p95: 2 } };
  r.measures[0].budgets = [{ metric: 'cpu', stat: 'p50', limit: 40, actual: p50, pass: p50 <= 40 }];
  return r;
};

test('one definition per metric: legend once, no repeated banner, budgets sit in the metric table', () => {
  const html = renderHtml([withAgg('t', '2026-12-01T11:00:00Z', 39)]);
  assert.equal((html.match(/% of one core/g) ?? []).length, 3); // legend, metric tooltip, iteration header tooltip
  assert.doesNotMatch(html, /Machinery columns/);
  assert.doesNotMatch(html, /<h5>Budgets/);
  assert.match(html, /<b>39<\/b> <span class="badge ok">✓<\/span> <span class="mut">≤ 40/);
});

test('compare: earlier runs are listed with file and time, the previous run is preselected and the delta is rendered', () => {
  const cur = withAgg('t', '2026-12-01T11:00:00Z', 39);
  const old1 = snapshotOf('t-2026-12-01T10-00-00.json', withAgg('t', '2026-12-01T10:00:00Z', 30));
  const old2 = snapshotOf('t-2026-12-01T10-30-00.json', withAgg('t', '2026-12-01T10:30:00Z', 41, 'Other phone'));
  const other = snapshotOf('x-2026-12-01T10-30-00.json', withAgg('x', '2026-12-01T10:30:00Z', 1));
  const html = renderHtml([cur], [old1, old2, other]);
  assert.match(html, /<option value="0" selected>t-2026-12-01T10-30-00\.json · 2026-12-01 10:30 · Other phone/);
  assert.match(html, /<option value="1">t-2026-12-01T10-00-00\.json/);
  assert.doesNotMatch(html, /x-2026-12-01/);
  assert.match(html, /\+9 \(\+30%\)/); // 39 vs 30 (cpu p50), shown in the (hidden) table of the second choice
  assert.match(html, /class="cmp" data-prev="1" hidden/);
  assert.match(html, /class="cmp" data-prev="0"><p class="warn">⚠ different device/);
  assert.doesNotMatch(renderHtml([cur]), /class="compare"/);
});
