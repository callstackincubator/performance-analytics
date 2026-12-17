import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { CompareSummary, MeasureVerdict, StatRow, Verdict } from './compare.ts';
import { renderMarkdown } from './compare-md.ts';
import { findCompareJson, parseShowArgs, readSummary, renderSaved } from './compare-show.ts';
import { painter, renderResult } from './compare-ui.ts';

const row = (base: number, head: number, lo: number, hi: number): StatRow => ({
  base, head, delta: head - base, pct: Math.round(((head - base) / base) * 1000) / 10, change: head > base ? 'worse' : 'better', ci: { lo, hi }, ciUnit: 'pct', significant: lo > 0 || hi < 0,
});
const metric = (m: string, unit: string, verdict: Verdict, p50: StatRow, p95: StatRow, decidedAt?: number | null) => ({ metric: m, unit, samples: { base: 20, head: 20 }, p50, p95, verdict, ...(decidedAt === undefined ? {} : { decidedAt }) }) as unknown as MeasureVerdict['metrics'][number];

const all: MeasureVerdict[] = [
  {
    title: 'comments | open',
    measure: 'open-comments',
    metrics: [
      metric('cpu', '%', 'regression', row(38.3, 46.9, 20.3, 24.7), row(38.9, 49.6, 21, 31.1)),
      metric('memory', 'MB', 'same', row(111.8, 108, -11.6, 4.9), row(120, 118, -9, 5)),
      metric('jank', '%', 'improvement', row(10, 6, -40, -30), row(12, 7, -45, -35)),
      metric('initialDisplay', 'ms', 'inconclusive', row(600, 640, -2, 14), row(700, 760, -3, 20)),
      metric('hitch', 'ms/s', 'informational', row(5, 9, -10, 90), row(6, 10, -10, 90)),
    ],
  },
  { title: 'posts', measure: 'open-posts', metrics: [metric('fullDisplay', 'ms', 'same', row(600, 601, -3, 3), row(700, 701, -3, 3))] },
];
const make = (over: Partial<CompareSummary> = {}, measures = all): CompareSummary => ({
  schema: 1, verdict: 'regression', counts: { regression: 1, improvement: 1, same: 2, inconclusive: 1, 'n/a': 0 },
  threshold: { pct: 5, stat: 'p50', confidence: 0.95, minAbsDelta: {} as never },
  base: { ref: 'main', sha: 'abcdef0123456789'.padEnd(40, '0') }, head: { ref: 'feat/x', sha: '1234567890abcdef'.padEnd(40, '0'), dirty: true },
  platform: 'ios', device: 'iPhone 17 Pro', alternations: 3, iterations: { base: 60, head: 60 }, warnings: ['launches differ in thermal state'], measures, ...over,
});
const only = (verdict: Verdict, counts: Partial<CompareSummary['counts']>, v: 'regression' | 'ok') => make({ verdict: v, counts: { regression: 0, improvement: 0, same: 0, inconclusive: 0, 'n/a': 0, ...counts }, warnings: [] }, [{ title: 't', measure: 'm', metrics: [metric('cpu', '%', verdict, row(10, 10.2, -1, 1), row(10, 10, -1, 1))] }]);

test('md: regression has header, one table per test, markers, totals and exit 1', () => {
  const md = renderMarkdown(make());
  assert.match(md, /^## perfkit-cli compare: 🔴 regression/);
  assert.match(md, /- \*\*base\*\* `main @ abcdef012`\n- \*\*head\*\* `feat\/x @ 123456789` \+ uncommitted\n- \*\*device\*\* iPhone 17 Pro \(ios\)\n- \*\*launches\*\* 3 per side, interleaved \(ABAB\)/);
  assert.equal(md.match(/^### /gm)!.length, 2);
  assert.match(md, /### comments \| open › open-comments/);
  assert.match(md, /\| verdict \| metric \| base p50 \| head p50 \| Δ p50 \| 95% range \| p95 Δ \|\n\| --- \| --- \| ---: \| ---: \| ---: \| ---: \| ---: \|/);
  for (const m of ['🔴 REGRESSION | cpu | 38.3 % | 46.9 % | +22.5% | +20.3…+24.7% | +27.5%', '🟢 improved | jank', '🟡 unclear | initialDisplay', '⚪ same | memory', 'ℹ️ info | hitch']) assert.ok(md.includes(m), m);
  assert.match(md, /> ⚠ launches differ in thermal state/);
  assert.match(md, /🔴 1 regression · 🟡 1 unclear · 🟢 1 improved · ⚪ 2 same \(60\/60 measured iterations\)/);
  assert.match(md, /hitch is informational \(unstable\); it never counts as a regression/);
  assert.match(md, /\*\*1 regression → exit 1\*\*\n$/);
});

test('md: unclear, same and improved summaries end in exit 0', () => {
  const unclear = renderMarkdown(only('inconclusive', { inconclusive: 1 }, 'ok'));
  assert.match(unclear, /^## perfkit-cli compare: 🟢 no regression/);
  assert.ok(unclear.includes('🟡 unclear | cpu'));
  assert.match(unclear, /\n0 regressions · 🟡 1 unclear/); // no red marker when nothing regressed
  assert.match(unclear, /\*\*no regression → exit 0\*\*/);
  const same = renderMarkdown(only('same', { same: 1 }, 'ok'));
  assert.ok(same.includes('⚪ same | cpu'));
  assert.ok(!same.includes('ℹ️'));
});

test('md: auto mode shows launches, stop reason and decided-at-N', () => {
  const measures: MeasureVerdict[] = [{ title: 't', measure: 'm', metrics: [metric('cpu', '%', 'regression', row(10, 20, 80, 120), row(10, 20, 80, 120), 3), metric('memory', 'MB', 'inconclusive', row(10, 11, -5, 30), row(10, 11, -5, 30), null)] }];
  const md = renderMarkdown(make({ alternations: 5, adaptive: { min: 3, max: 10, waitFor: 'all', stop: 'all decided', interimConfidence: 0.995 }, warnings: [] }, measures));
  assert.match(md, /\*\*launches\*\* 5 pairs run per side \(auto, min 3, max 10\), stopped: all decided/);
  assert.match(md, /\| decided \|$/m);
  assert.ok(md.includes('(decided at 3) |'));
});

test('md and text: a test that fails on head only fails the compare; one that could not run is listed with its error, and does not', () => {
  const tests: CompareSummary['tests'] = [
    { title: 'posts', status: 'compared' },
    { title: 'albums', status: 'failed-on-head', failures: [{ side: 'head', n: 1, error: 'element not found', log: 'head-1-retry-1.log' }] },
    { title: 'list', status: 'could-not-run', failures: [{ side: 'base', n: 1, error: 'timeout', log: 'base-1-retry-1.log' }, { side: 'head', n: 1, error: 'timeout', log: 'head-1-retry-1.log' }] },
  ];
  const failing = make({ verdict: 'regression', counts: { regression: 0, improvement: 0, same: 1, inconclusive: 0, 'n/a': 0 }, warnings: [], tests }, [all[1]]);
  const md = renderMarkdown(failing);
  assert.match(md, /^## perfkit-cli compare: 🔴 regression/);
  assert.match(md, /### Not compared\n\n- 🔴 'albums' fails on head only: head #1: element not found \(head-1-retry-1.log\)\n- 🟡 'list' could not run: base #1: timeout \(base-1-retry-1.log\); head #1: timeout \(head-1-retry-1.log\)/);
  assert.match(md, /\*\*1 test fails on head only → exit 1\*\*/);
  const text = renderResult(failing, failing.iterations, 'compare.json', painter(false)).join('\n');
  assert.match(text, /✗ 'albums' fails on head only/);
  assert.match(text, /○ 'list' could not run/);
  assert.match(text, /1 test fails on head only → exit 1/);

  const fine = make({ verdict: 'ok', counts: { regression: 0, improvement: 0, same: 1, inconclusive: 0, 'n/a': 0 }, warnings: [], tests: tests.filter((t) => t.status !== 'failed-on-head') }, [all[1]]);
  assert.match(renderMarkdown(fine), /\*\*no regression → exit 0\*\*/);
  assert.match(renderMarkdown(fine), /- 🟡 'list' could not run/);
});

test('show: text is exactly what compare printed for the same summary', () => {
  const s = make();
  const printed = renderResult(s, { base: 60, head: 60 }, '/r/compare/x/compare.json', painter(false)).join('\n');
  assert.equal(renderSaved(s, '/r/compare/x/compare.json', 'text'), printed);
});

test('show: finds the latest compare.json, a file or a directory, and rejects junk', () => {
  const root = mkdtempSync(join(tmpdir(), 'cmp-show-'));
  const write = (stamp: string, s: CompareSummary) => {
    mkdirSync(join(root, 'performance', 'reports', 'compare', stamp), { recursive: true });
    writeFileSync(join(root, 'performance', 'reports', 'compare', stamp, 'compare.json'), JSON.stringify(s));
  };
  assert.throws(() => findCompareJson(root), /no saved compare/);
  write('2026-12-01T10-00-00', make({ verdict: 'ok' }));
  write('2026-12-02T10-00-00', make());
  const latest = findCompareJson(root);
  assert.match(latest, /2026-12-02T10-00-00\/compare\.json$/);
  assert.equal(readSummary(latest).verdict, 'regression');
  assert.match(findCompareJson(root, 'performance/reports/compare/2026-12-01T10-00-00'), /2026-12-01T10-00-00\/compare\.json$/);
  assert.throws(() => findCompareJson(root, 'nope'), /does not exist/);
  writeFileSync(join(root, 'bad.json'), '{"schema":2}');
  assert.throws(() => readSummary(join(root, 'bad.json')), /not a compare summary/);
});

test('show: argument parsing', () => {
  assert.deepEqual(parseShowArgs([]), { format: 'text' });
  assert.deepEqual(parseShowArgs(['p', '--format', 'md']), { path: 'p', format: 'md' });
  assert.deepEqual(parseShowArgs(['--format=text']), { format: 'text' });
  assert.match(parseShowArgs(['--format', 'xml']) as string, /--format needs one of/);
  assert.match(parseShowArgs(['--nope']) as string, /unknown option/);
  assert.match(parseShowArgs(['a', 'b']) as string, /unexpected argument/);
});
