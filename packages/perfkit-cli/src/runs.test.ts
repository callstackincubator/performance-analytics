import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { aggregate, checkBudgets, crossRunAggregates, type Metrics } from './metrics.ts';
import { crossRunFailures, latestPerTitle, mergeRun, renderMarkdown, REPORT_DIR, summarizeRuns, writeReport, type PerfReport } from './report.ts';
import { renderHtml } from './html.ts';
import { Scopes } from './scope.ts';

const m = (fullDisplay: number): Metrics => ({ initialDisplay: 1, fullDisplay, cpu: null, memory: null, fps: null });

/** A one-run report whose measured iterations have these fullDisplay values (plus one warmup that must be ignored). */
function report(values: number[], startedAt = '2026-01-01T00:00:00.000Z', limit = 100): PerfReport {
  const ph = { pass: true, ms: 1, steps: [] };
  const it = (n: number, phase: 'warmup' | 'measured', v: number) => ({ n, phase, run: ph, reset: ph, ready: null, metrics: m(v) });
  const iterations = [it(0, 'warmup', 9999), ...values.map((v, i) => it(i + 1, 'measured', v))];
  const agg = aggregate(values.map(m));
  return {
    title: 'open list', startedAt, durationMs: 1000, status: 'passed', device: 'd', build: 'release', fakeMetrics: ['initialDisplay', 'fullDisplay'], metricSources: [], fpsScope: 'device', fpsAvailable: false,
    iterations: { warmup: 1, measured: values.length }, setup: { steps: [] }, mocks: [],
    measures: [{ name: 'open', iterations, aggregate: agg, budgets: checkBudgets(agg, { fullDisplay: { p50: limit } }) }],
  };
}

test('crossRunAggregates: pooled over all samples, median over per-run percentiles', () => {
  const r1 = [10, 20, 30].map(m);
  const r2 = [100, 200, 300].map(m);
  const { pooled, median } = crossRunAggregates([aggregate(r1), aggregate(r2)], [...r1, ...r2]);
  assert.equal(pooled.fullDisplay.p50, 30); // nearest rank over [10,20,30,100,200,300]
  assert.equal(median.fullDisplay.p50, 20); // median of [20, 200] by nearest rank
  assert.equal(median.cpu.p50, null);
});

test('mergeRun accumulates runs and only summarizes across runs from the second one', () => {
  const one = mergeRun(undefined, report([10, 20, 30]), 0, 2);
  assert.equal(one.runs!.length, 1);
  assert.equal(one.crossRun, undefined);
  const two = mergeRun(one, report([100, 200, 300], '2026-01-01T00:01:00.000Z'), 1, 2);
  assert.equal(two.runs!.length, 2);
  assert.equal(two.startedAt, '2026-01-01T00:00:00.000Z');
  assert.equal(two.durationMs, 2000);
  assert.equal(two.crossRun![0].pooled.fullDisplay.p50, 30);
  assert.equal(two.crossRun![0].median.fullDisplay.p50, 20);
  // re-running the same run index replaces it
  assert.equal(mergeRun(two, report([1]), 1, 2).runs!.length, 2);
});

test('the pooled aggregate gates the budget; the median-of-runs verdict is reported beside it', () => {
  // p50 limit 100: pooled p50 = 30 passes
  const pass = summarizeRuns(mergeRun(mergeRun(undefined, report([10, 20, 30]), 0, 2), report([100, 200, 300]), 1, 2).runs!)!;
  assert.deepEqual(crossRunFailures(pass), []);
  // pooled p50 = 200 fails (limit 100) while every... median-of-runs p50 = 200 too
  const fail = summarizeRuns(mergeRun(mergeRun(undefined, report([150, 200, 250]), 0, 2), report([300, 400, 500]), 1, 2).runs!)!;
  assert.equal(crossRunFailures(fail).length, 1);
  assert.equal(fail[0].budgets.pooled[0].pass, false);
  const merged = mergeRun(mergeRun(undefined, report([150, 200, 250]), 0, 2), report([300, 400, 500]), 1, 2);
  assert.equal(merged.status, 'failed');
  assert.match(merged.error!, /pooled over 2 runs/);
});

test('writeReport keeps one timestamped file per invocation and the report shows the latest per test', () => {
  const root = mkdtempSync(join(tmpdir(), 'perf-runs-'));
  writeReport(root, report([10, 20]), { stamp: '2026-01-01T00-00-00', run: 0, planned: 2 });
  writeReport(root, report([30, 40], '2026-01-01T00:01:00.000Z'), { stamp: '2026-01-01T00-00-00', run: 1, planned: 2 });
  writeReport(root, report([50], '2026-01-02T00:00:00.000Z'), { stamp: '2026-01-02T00-00-00' });
  const dir = join(root, REPORT_DIR);
  const jsons = readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
  assert.deepEqual(jsons, ['open-list-2026-01-01T00-00-00.json', 'open-list-2026-01-02T00-00-00.json']);
  const first = JSON.parse(readFileSync(join(dir, jsons[0]), 'utf8')) as PerfReport;
  assert.equal(first.runs!.length, 2);
  assert.ok(existsSync(join(dir, 'index.html')));
  // the markdown shows the newest invocation only (a single run, no per-run headings)
  const md = readFileSync(join(dir, 'report.md'), 'utf8');
  assert.equal((md.match(/^## open list/gm) ?? []).length, 1);
  assert.doesNotMatch(md, /### Run 1/);
});

test('markdown and html show each run as its own table plus the cross-run aggregates and a toggle', () => {
  const merged = mergeRun(mergeRun(undefined, report([10, 20, 30]), 0, 2), report([100, 200, 300]), 1, 2);
  const md = renderMarkdown([merged]);
  assert.match(md, /### Run 1\/2/);
  assert.match(md, /### Run 2\/2/);
  assert.match(md, /### Across 2 runs/);
  assert.match(md, /pooled p50 \| pooled p95 \| median-of-runs p50/);
  const html = renderHtml([merged]);
  assert.match(html, /Run 2\/2/);
  assert.match(html, /data-agg="pooled"/);
  assert.match(html, /data-agg="median" hidden/);
  assert.match(html, /class="f-agg"/);
  // a single-run report has none of it
  assert.doesNotMatch(renderHtml([report([1])]), /class="f-agg"|data-agg=/);
});

test('latestPerTitle keeps the newest report of each test', () => {
  const a = report([1], '2026-01-01T00:00:00.000Z');
  const b = report([2], '2026-01-03T00:00:00.000Z');
  assert.deepEqual(latestPerTitle([b, a]).map((r) => r.startedAt), ['2026-01-03T00:00:00.000Z']);
});

test('perf.runs is scoped like the other config calls and validates its argument', () => {
  const s = new Scopes();
  assert.equal(s.resolve('/a.perf.ts', 't').runs, undefined);
  s.runs(3, '/a.perf.ts');
  assert.equal(s.resolve('/a.perf.ts', 't').runs, 3);
  s.describe('inner', () => s.runs(5, '/a.perf.ts'), '/a.perf.ts');
  assert.throws(() => s.runs(0, '/a.perf.ts'), /integer >= 1/);
  assert.throws(() => s.runs(1.5, '/a.perf.ts'), /integer >= 1/);
});

test('perf.config workers is validated; e2e.config workers is read from the file', async () => {
  const { validatePerfConfig } = await import('./build.ts');
  const { configuredWorkers } = await import('./e2e-config.ts');
  assert.equal(validatePerfConfig({ workers: 1 }).workers, 1);
  assert.throws(() => validatePerfConfig({ workers: 0 }), /workers must be an integer >= 1/);
  assert.throws(() => validatePerfConfig({ workers: '2' }), /workers must be an integer >= 1/);
  const root = mkdtempSync(join(tmpdir(), 'perf-workers-'));
  assert.equal(configuredWorkers(root), undefined);
  writeFileSync(join(root, 'e2e.config.ts'), 'export default {\n  workers: 3, // x\n};\n');
  assert.equal(configuredWorkers(root), 3);
});
