import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { CompareSummary, MeasureVerdict, MetricVerdict, StatRow, Verdict } from './compare.ts';
import { renderCompareHtml } from './compare-html.ts';
import { writeHtmlReport } from './compare-show.ts';

const row = (base: number, head: number, lo: number, hi: number): StatRow => ({
  base, head, delta: head - base, pct: Math.round(((head - base) / base) * 1000) / 10, change: head > base ? 'worse' : 'better', ci: { lo, hi }, ciUnit: 'pct', significant: lo > 0 || hi < 0,
});
const launches = (b: number[], h: number[]) => b.flatMap((p, i) => [{ side: 'base' as const, n: i + 1, p50: p }, { side: 'head' as const, n: i + 1, p50: h[i] }]);
const metric = (m: string, verdict: Verdict, p: StatRow, extra: Partial<MetricVerdict> = {}) => ({ metric: m, unit: 'ms', samples: { base: 20, head: 20 }, p50: p, p95: p, verdict, ...extra }) as MetricVerdict;

const measures: MeasureVerdict[] = [
  { title: 'posts <screen> & more', measure: 'open-posts', metrics: [
    metric('fullDisplay', 'regression', row(600, 700, 10, 20), { decidedAt: 3, launches: launches([598, 602, 600], [690, 700, 710]) }),
    metric('cpu', 'same', row(20, 20.1, -1, 1), { decidedAt: 3, launches: launches([20, 20, 20], [20, 20.1, 20.2]) }),
    metric('hitch', 'informational', row(5, 9, -10, 90), { decidedAt: null, launches: launches([5, 5, 5], [9, 9, 9]) }),
  ] },
];
const summary: CompareSummary = {
  schema: 1, verdict: 'regression', counts: { regression: 1, improvement: 0, same: 1, inconclusive: 0, 'n/a': 0 },
  threshold: { pct: 5, stat: 'p50', confidence: 0.95, minAbsDelta: {} as never },
  base: { ref: 'main', sha: 'a'.repeat(40) }, head: { ref: 'feat/x', sha: 'b'.repeat(40), dirty: true },
  platform: 'ios', device: 'iPhone 17 Pro', alternations: 3, iterations: { base: 60, head: 60 },
  adaptive: { min: 3, max: 10, waitFor: 'all', stop: 'all decided', interimConfidence: 0.995 },
  launches: launches([1, 1, 1], [1, 1, 1]).map((l) => ({ side: l.side, n: l.n, report: `${l.side}-${l.n}/index.html` })),
  warnings: ['launches differ in thermal state'], measures,
};

test('html: header, verdict table, per-launch values in ABAB order, launch links', () => {
  const h = renderCompareHtml(summary);
  assert.match(h, /^<!doctype html>/);
  assert.match(h, /<code>main @ aaaaaaaaa<\/code>/);
  assert.match(h, /<code>feat\/x @ bbbbbbbbb<\/code> \+ uncommitted/);
  assert.match(h, /iPhone 17 Pro \(ios\)/);
  assert.match(h, /3 pairs \(auto, min 3, max 10\), stopped: all decided/);
  assert.match(h, /pair 3/);
  assert.match(h, /5% on p50, 95% interval, 99\.5% when decided early/);
  assert.match(h, /<b>1 regression<\/b> · 0 unclear · 0 improved · 1 same/);
  assert.match(h, /1 regression → exit 1/);
  assert.match(h, /<span class="badge bad">REGRESSION<\/span>/);
  assert.match(h, /posts &lt;screen&gt; &amp; more/);
  assert.ok(!h.includes('posts <screen>'));
  // ABAB header order
  const ths = [...h.matchAll(/<th class="(?:base|head)[^"]*">((?:base|head) #\d)<\/th>/g)].map((m) => m[1]);
  assert.deepEqual(ths, ['base #1', 'head #1', 'base #2', 'head #2', 'base #3', 'head #3']);
  assert.match(h, /<tr><td>fullDisplay <span class="mut">ms<\/span><\/td><td class="n base">598<\/td><td class="n head">690<\/td><td class="n base">602<\/td><td class="n head">700<\/td>/);
  for (const side of ['base', 'head']) for (const n of [1, 2, 3]) assert.ok(h.includes(`href="${side}-${n}/index.html"`));
  assert.match(h, /hitch is informational/);
  assert.match(h, /⚠ launches differ in thermal state/);
});

test('html: self-contained, with no external assets', () => {
  const h = renderCompareHtml(summary);
  assert.ok(!/(src|href)="https?:/i.test(h) && !/@import|url\(/i.test(h));
  assert.ok(!/<script src|<link /i.test(h));
});

test('html: fixed mode and a saved summary without per-launch data still render', () => {
  const old = { ...summary, adaptive: undefined, launches: undefined, iterations: undefined, measures: measures.map((m) => ({ ...m, metrics: m.metrics.map((x) => ({ ...x, launches: undefined, decidedAt: undefined })) })) } as CompareSummary;
  const h = renderCompareHtml(old);
  assert.match(h, /3 per side, interleaved \(ABAB\)/);
  assert.doesNotMatch(h, /interleaved \(ABAB\), interleaved/);
  assert.ok(!h.includes('p50 per launch'));
  assert.ok(!h.includes('Launch reports:'));
  assert.ok(!h.includes('decided at'));
});

test('html: no regression and no metrics', () => {
  const ok = renderCompareHtml({ ...summary, verdict: 'ok', counts: { ...summary.counts, regression: 0 } });
  assert.match(ok, /no regression → exit 0/);
  assert.match(renderCompareHtml({ ...summary, measures: [] }), /no metric was compared/);
});

test('html: writeHtmlReport puts index.html next to compare.json', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cmp-html-'));
  const out = writeHtmlReport(summary, join(dir, 'compare.json'));
  assert.equal(out, join(dir, 'index.html'));
  assert.match(readFileSync(out, 'utf8'), /Compare report/);
});

test('attachLaunches: p50 per launch in launch order, skipping launches without the metric', async () => {
  const { attachLaunches } = await import('./compare.ts');
  const ms: MeasureVerdict[] = [{ title: 't', measure: 'm', metrics: [metric('cpu', 'same', row(1, 1, 0, 0)), metric('memory', 'same', row(1, 1, 0, 0))] }];
  const sample = (cpu: number[], memory?: number[]) => [{ title: 't', measure: 'm', metrics: { cpu: [cpu], ...(memory ? { memory: [memory] } : {}) } }];
  attachLaunches(ms, [
    { side: 'base', n: 1, samples: sample([10, 20, 30]) },
    { side: 'head', n: 1, samples: sample([12], [5]) },
  ]);
  assert.deepEqual(ms[0].metrics[0].launches, [{ side: 'base', n: 1, p50: 20 }, { side: 'head', n: 1, p50: 12 }]);
  assert.deepEqual(ms[0].metrics[1].launches, [{ side: 'head', n: 1, p50: 5 }]);
});
