import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CompareSummary, MeasureVerdict, StatRow, Verdict } from './compare.ts';
import { colorFor, ellipsize, launchLine, painter, renderHeader, renderResult, renderTable, stepLine } from './compare-ui.ts';

const plain = painter(false);
const row = (base: number, head: number, lo: number, hi: number): StatRow => ({
  base, head, delta: head - base, pct: Math.round(((head - base) / base) * 1000) / 10, change: head > base ? 'worse' : 'better', ci: { lo, hi }, ciUnit: 'pct', significant: lo > 0 || hi < 0,
});
const metric = (m: string, unit: string, verdict: Verdict, p50: StatRow, p95: StatRow) => ({ metric: m, unit, samples: { base: 20, head: 20 }, p50, p95, verdict }) as unknown as MeasureVerdict['metrics'][number];

const measures: MeasureVerdict[] = [
  {
    title: 'open the comments screen with a very long title that keeps going well past any reasonable terminal width and then some more',
    measure: 'open-comments',
    metrics: [
      metric('cpu', '%', 'regression', row(38.3, 46.9, 20.3, 24.7), row(38.9, 49.6, 21, 31.1)),
      metric('memory', 'MB', 'same', row(111.8, 108, -11.6, 4.9), row(120, 118, -9, 5)),
      metric('jank', '%', 'improvement', row(10, 6, -40, -30), row(12, 7, -45, -35)),
      metric('initialDisplay', 'ms', 'inconclusive', row(600, 640, -2, 14), row(700, 760, -3, 20)),
    ],
  },
  { title: 'posts', measure: 'open-posts', metrics: [metric('fullDisplay', 'ms', 'same', row(600, 601, -3, 3), row(700, 701, -3, 3))] },
];

const summary: CompareSummary = {
  schema: 1, verdict: 'regression', counts: { regression: 1, improvement: 1, same: 2, inconclusive: 1, 'n/a': 0 },
  threshold: { pct: 5, stat: 'p50', confidence: 0.95, minAbsDelta: {} as never },
  base: { ref: 'HEAD', sha: 'e32feeb0e'.padEnd(40, '0') }, head: { ref: 'feat/perfkit-cli', sha: 'e32feeb0e'.padEnd(40, '0'), dirty: true },
  platform: 'ios', device: "Hur's iPhone 17 pro max", alternations: 2, warnings: ['launches differ in thermal state'], measures,
};

test('table: all four verdicts, grouped by test, never wider than 100 columns', () => {
  const t = renderTable(measures, plain);
  for (const l of t) assert.ok(l.length <= 100, `${l.length}: ${l}`);
  const text = t.join('\n');
  for (const v of ['REGRESSION', 'improved', 'unclear', 'same']) assert.match(text, new RegExp(`^${v}\\s`, 'm'));
  assert.match(t.find((l) => l.includes('cpu'))!, /REGRESSION\s+cpu\s+38\.3 %\s+46\.9 %\s+\+22\.5%\s+\+20\.3…\+24\.7%\s+\+27\.5%/);
  const long = t.find((l) => l.startsWith('open the comments'))!;
  assert.equal(long.length, 100);
  assert.ok(long.endsWith('…'));
  assert.ok(t.includes('posts › open-posts'));
  assert.ok(t.indexOf('posts › open-posts') > t.findIndex((l) => l.includes('initialDisplay')));
  // rules: above and below the header, under each title, after each group; never two in a row
  const isRule = (l: string) => /^─+$/.test(l);
  assert.equal(t.filter(isRule).length, 6);
  assert.ok(isRule(t[0]) && isRule(t[2]) && isRule(t[t.length - 1]));
  assert.ok(t.every((l, i) => !(isRule(l) && isRule(t[i + 1] ?? ''))), 'no touching rules');
  assert.ok(isRule(t[t.indexOf('posts › open-posts') + 1]));
  assert.ok(t.filter(isRule).every((l) => l.length === t[0].length));
  assert.match(t[1], /95% range/);
  assert.match(t.find((l) => l.includes('memory'))!, /\s-11\.6…\+4\.9%\s/);
});

test('result: totals, exit meaning and compare.json path', () => {
  const r = renderResult(summary, { base: 20, head: 20 }, '/x/compare.json', plain);
  assert.ok(r.includes('1 regression · 1 unclear · 1 improved · 2 same  (20/20 measured iterations)'));
  assert.ok(r.includes('1 regression → exit 1'));
  assert.ok(r.includes('summary: /x/compare.json'));
  assert.ok(r.includes('⚠ launches differ in thermal state'));
  const ok = renderResult({ ...summary, verdict: 'ok', counts: { ...summary.counts, regression: 0 }, warnings: [] }, undefined, '/x', plain);
  assert.ok(ok.includes('no regression → exit 0'));
});

test('header, step and launch lines', () => {
  const h = renderHeader(summary, plain);
  assert.equal(new Set(h.map((l) => l.length)).size, 1, 'box is rectangular');
  assert.match(h.join('\n'), /base\s+HEAD @ e32feeb0e\s+│\n.*head\s+feat\/perfkit-cli @ e32feeb0e \+ uncommitted/);
  assert.match(h.join('\n'), /device\s+Hur's iPhone 17 pro max \(ios\)/);
  assert.match(h.join('\n'), /launches\s+2 per side/);
  assert.equal(stepLine(true, 'head build', plain, { ms: 94000, detail: 'build-head.log' }), '✓ head build  1m34s  build-head.log');
  assert.equal(launchLine(1, 4, 'base', 1, plain, { ok: true, ms: 34000, detail: '20 iterations measured' }), '[1/4] base #1 ✓ 34s  20 iterations measured');
  assert.equal(launchLine(2, 8, 'head', 1, plain, { ok: false, ms: 5000 }), '[2/8] head #1 ✗ 5s');
});

test('colour: on only for TTY without NO_COLOR and not with --json', () => {
  assert.equal(colorFor({ isTTY: true }, false, {}), true);
  assert.equal(colorFor({ isTTY: false }, false, {}), false);
  assert.equal(colorFor({ isTTY: true }, false, { NO_COLOR: '1' }), false);
  assert.equal(colorFor({ isTTY: true }, true, {}), false);
  assert.match(painter(true)('red', 'x'), /\x1b\[31mx/);
  assert.equal(ellipsize('abcdef', 4), 'abc…');
});
