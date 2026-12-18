import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CompareSummary, MeasureVerdict, StatRow, Verdict } from './compare.ts';
import { colorFor, ellipsize, launchLine, painter, renderHeader, renderResult, renderTable, sameMarginsText, sameNeeds, stepLine } from './compare-ui.ts';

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

test('auto mode: launch lines count up to an unknown total, the table says when each verdict was decided, the footer says why it stopped', () => {
  assert.equal(launchLine(7, null, 'base', 4, plain, { ok: true, ms: 34000, detail: '10 iterations measured' }), '[ 7/…] base #4 ✓ 34s  10 iterations measured');
  assert.equal(launchLine(8, null, 'head', 4, plain, { ok: true, ms: 34000, detail: '10 iterations measured · decided 3/4' }), '[ 8/…] head #4 ✓ 34s  10 iterations measured · decided 3/4');
  const auto: MeasureVerdict[] = [{ title: 'posts', measure: 'open-posts', metrics: [
    { ...metric('fullDisplay', 'ms', 'regression', row(600, 700, 9, 25), row(700, 800, 9, 25)), decidedAt: 3 },
    { ...metric('cpu', 'ms', 'same', row(20, 20.2, -2, 2), row(20, 20.2, -2, 2)), decidedAt: 5 },
    { ...metric('hitch', 'ms/s', 'inconclusive', row(50, 56, -20, 30), row(50, 56, -20, 30)), decidedAt: null },
  ] }];
  const t = renderTable(auto, plain);
  for (const l of t) assert.ok(l.length <= 100, `${l.length}: ${l}`);
  assert.match(t[1], /range\s+p95 Δ\s+decided$/);
  assert.match(t.find((l) => l.startsWith('REGRESSION'))!, /\(decided at 3\)$/);
  assert.match(t.find((l) => l.startsWith('same'))!, /\(decided at 5\)$/);
  assert.ok(!t.find((l) => l.startsWith('unclear'))!.includes('decided at'));
  const s = { ...summary, alternations: 5, adaptive: { min: 3, max: 10, waitFor: 'all' as const, stop: 'all decided' as const, interimConfidence: 0.995 } };
  const footer = renderResult(s, undefined, '/x', plain).join('\n');
  assert.match(footer, /5 pairs run \(min 3, max 10\) · stopped: all decided · ranges are 99.5% when decided early, 95% at max/);
  assert.match(renderResult({ ...s, adaptive: { ...s.adaptive, stop: 'max reached' } }, undefined, '/x', plain).join('\n'), /stopped: max reached/);
  assert.match(renderHeader({ ...summary, auto: { min: 3, max: 10 } }, plain).join('\n'), /launches\s+3 to 10 per side, interleaved \(ABAB\), stops when decided/);
  assert.doesNotMatch(renderResult(summary, undefined, '/x', plain).join('\n'), /pairs run/);
  assert.doesNotMatch(renderTable(measures, plain).join('\n'), /decided/);
});

test('hitch is shown as info and the footer says it never counts', () => {
  const m: MeasureVerdict[] = [{ title: 'posts', measure: 'open', metrics: [
    metric('jank', '%', 'inconclusive', row(10, 9.7, -12, 20.4), row(12, 11, -12, 20)),
    metric('hitch', 'ms/s', 'informational', row(50, 120, 10, 300), row(60, 150, 20, 300)),
  ] }];
  const t = renderTable(m, plain);
  assert.match(t.find((l) => l.includes('hitch'))!, /^info\s+hitch\s+50 ms\/s\s+120 ms\/s\s+\+140%\s+\+10…\+300%/);
  assert.match(t.find((l) => l.includes('jank'))!, /^unclear\s+jank/);
  const r = renderResult({ ...summary, measures: m, verdict: 'ok', counts: { regression: 0, improvement: 0, same: 0, inconclusive: 1, 'n/a': 0 } }, undefined, '/x', plain);
  assert.ok(r.includes('hitch is informational (unstable); it never counts as a regression'));
  assert.ok(!renderResult(summary, undefined, '/x', plain).join('\n').includes('informational'));
});

test('colour: on only for TTY without NO_COLOR and not with --json', () => {
  assert.equal(colorFor({ isTTY: true }, false, {}), true);
  assert.equal(colorFor({ isTTY: false }, false, {}), false);
  assert.equal(colorFor({ isTTY: true }, false, { NO_COLOR: '1' }), false);
  assert.equal(colorFor({ isTTY: true }, true, {}), false);
  assert.match(painter(true)('red', 'x'), /\x1b\[31mx/);
  assert.equal(ellipsize('abcdef', 4), 'abc…');
});

test('an unclear row says what its interval had to stay inside to be same', () => {
  const unclear = (m: string, unit: string, p50: StatRow, sameMargin?: number) => ({ ...metric(m, unit, 'inconclusive', p50, p50), sameMargin });
  assert.equal(sameNeeds(unclear('cpu', '%', row(53, 51.3, -10.7, 8.2), 12.5)), '±12.5%');
  // display time: a 0.4 ms change, under the 10 ms floor, which at a 36 ms base is wider than ±5%
  assert.equal(sameNeeds(unclear('initialDisplay', 'ms', row(36.1, 36.5, -40, 35), 5)), '±10 ms');
  assert.equal(sameNeeds(unclear('initialDisplay', 'ms', row(600, 640, -2, 14), 5)), '±5%', 'at 600 ms the floor is the narrower');
  assert.equal(sameNeeds(unclear('jank', '%', { ...row(0, 0.4, -0.2, 1.1), pct: null, ciUnit: 'abs' }, 10)), '±0.5 %', 'a zero base has an interval in the unit');
  assert.equal(sameNeeds(unclear('cpu', '%', row(53, 51.3, -10.7, 8.2))), null, 'older summaries have no margin');
  assert.equal(sameNeeds({ ...metric('cpu', '%', 'same', row(53, 52, -3, 3), row(53, 52, -3, 3)), sameMargin: 12.5 }), null);

  const t = renderTable([{ title: 'posts', measure: 'open-posts', metrics: [unclear('cpu', '%', row(53, 51.3, -10.7, 8.2), 12.5)] }], plain);
  assert.match(t.find((l) => l.startsWith('unclear'))!, /-10\.7…\+8\.2% \(needs ±12\.5%\)/);
  for (const l of t) assert.ok(l.length <= 100, `${l.length}: ${l}`);
});

test('sameMarginsText: the threshold, then the judged metrics held to another margin', () => {
  const t = (sameMargin?: Record<string, number>) => sameMarginsText({ ...summary.threshold, sameMargin: sameMargin as never });
  assert.equal(t({ initialDisplay: 5, cpu: 12.5, memory: 5, jank: 10, hitch: 5 }), '±5%; cpu ±12.5%, jank ±10%');
  assert.equal(t({ cpu: 5, hitch: 20 }), '±5%', 'informational metrics are never judged');
  assert.equal(t(undefined), null);
});
