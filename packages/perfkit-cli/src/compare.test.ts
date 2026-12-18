import assert from 'node:assert/strict';
import test from 'node:test';
import { addLaunch, classify, compareSides, conditionWarnings, describeSide, failedLaunchWarnings, measuredIterations, MIN_ABS_DELTA, missingMetricWarnings, runsNotes, summarize, type SideSamples, type StatRow } from './compare.ts';
import { schedule } from './compare-run.ts';
import { DEFAULT_SAME_MARGIN_PCT, resolveSameMargins, sameMarginError } from './compare-settings.ts';
import { parseCompareArgs } from './args.ts';
import { validatePerfConfig } from './build.ts';
import { aggregate } from './metrics.ts';
import { mulberry32 } from './stats.ts';
import type { IterationRecord, PerfReport } from './report.ts';
import type { Metrics } from './metrics.ts';

const row = (over: Partial<StatRow>): StatRow => ({ base: 100, head: 110, delta: 10, pct: 10, change: 'worse', ci: { lo: 5, hi: 15 }, ciUnit: 'pct', significant: true, ...over });

test('classify: past the threshold, past the unit floor and significant is a regression', () => {
  assert.equal(classify('fullDisplay', row({}), 5), 'regression');
});

test('classify: the same size change with an interval that includes zero is unclear, not a regression', () => {
  assert.equal(classify('fullDisplay', row({ ci: { lo: -3, hi: 20 }, significant: false }), 5), 'inconclusive');
});

test('classify: same is proven: the whole interval inside ±threshold, or inside the unit floor for a change under it', () => {
  assert.equal(classify('fullDisplay', row({ pct: 3, delta: 3, ci: { lo: -2, hi: 4 } }), 5), 'same');
  assert.equal(classify('fullDisplay', row({ base: 4, head: 6, delta: 2, pct: 50, ci: { lo: -50, hi: 75 } }), 5), 'same'); // 2 ms < 10 ms floor, interval ±3 ms
  assert.equal(classify('cpu', row({ base: 2, head: 2.8, delta: 0.8, pct: 40, ci: { lo: -10, hi: 40 } }), 5), 'same'); // 0.8 pp < 1 pp floor, interval -0.2…+0.8 pp
  assert.ok(MIN_ABS_DELTA.cpu === 1);
});

test('classify: a small point change with a wide interval is unclear, not same', () => {
  // a real iPhone run: jank p50 -2.7%, 95% interval -12…+20.4%
  assert.equal(classify('jank', row({ base: 10, head: 9.73, delta: -0.27, pct: -2.7, change: 'better', ci: { lo: -12, hi: 20.4 }, significant: false }), 5), 'inconclusive');
  assert.equal(classify('fullDisplay', row({ pct: 3, delta: 3, ci: { lo: -20, hi: 20 } }), 5), 'inconclusive');
  assert.equal(classify('fullDisplay', row({ pct: 3, delta: 3, ci: null }), 5), 'inconclusive', 'no interval, no proof');
  assert.equal(classify('fullDisplay', row({ base: 1000, head: 1030, pct: 3, delta: 30, ci: { lo: 1, hi: 8 } }), 5), 'inconclusive', 'significant but not proven small');
});

test('classify: a significant improvement is reported but is not a regression', () => {
  assert.equal(classify('fullDisplay', row({ head: 80, delta: -20, pct: -20, change: 'better', ci: { lo: -25, hi: -15 } }), 5), 'improvement');
});

test('classify: the threshold is configurable', () => {
  assert.equal(classify('fullDisplay', row({ pct: 10, delta: 10 }), 15), 'same');
  assert.equal(classify('fullDisplay', row({ pct: 10, delta: 10 }), 2), 'regression');
});

test('classify: a same margin wider than the threshold proves same, and never hides a regression', () => {
  // an Android emulator run with the same app on both sides: jank p50 -4.1%, 95% interval -8.2…+1.7% after 10 pairs
  const jank = row({ base: 88.4, head: 84.8, delta: -3.6, pct: -4.1, change: 'better', ci: { lo: -8.2, hi: 1.7 }, significant: false });
  assert.equal(classify('jank', jank, 5), 'inconclusive', 'the margin defaults to the threshold');
  assert.equal(classify('jank', jank, 5, 10), 'same');
  assert.equal(classify('jank', row({ ci: { lo: 1, hi: 9 } }), 5, 10), 'regression', '+10% with an interval above zero is past the threshold');
  assert.equal(classify('jank', row({ pct: 3, delta: 3, ci: { lo: -2, hi: 4 } }), 5, 3), 'inconclusive', 'a margin may also be tighter');
});

test('resolveSameMargins: cpu and jank default wider, the rest use the threshold, the config wins', () => {
  const d = resolveSameMargins(5);
  assert.equal(d.cpu, DEFAULT_SAME_MARGIN_PCT.cpu);
  assert.equal(d.jank, DEFAULT_SAME_MARGIN_PCT.jank);
  assert.equal(d.memory, 5);
  assert.equal(d.fullDisplay, 5);
  assert.equal(resolveSameMargins(15).cpu, 15, 'never tighter than the threshold by default');
  assert.equal(resolveSameMargins(15).jank, 15);
  assert.deepEqual([resolveSameMargins(5, { memory: 8, cpu: 3 }).memory, resolveSameMargins(5, { memory: 8, cpu: 3 }).cpu], [8, 3]);
});

test('compare.sameMargin is validated', () => {
  assert.equal(sameMarginError({ cpu: 12.5, memory: 7 }), undefined);
  assert.match(sameMarginError({ fps: 5 })!, /unknown key "compare.sameMargin.fps"/);
  assert.match(sameMarginError({ hitch: 5 })!, /cannot set hitch: it is informational/);
  for (const bad of [0, -1, Number.NaN, '5']) assert.match(sameMarginError({ cpu: bad })!, /compare.sameMargin.cpu must be a positive number/);
  for (const bad of [5, [], null]) assert.match(sameMarginError(bad)!, /must be an object/);
  assert.deepEqual(validatePerfConfig({ compare: { sameMargin: { jank: 8 } } }).compare, { sameMargin: { jank: 8 } });
  assert.throws(() => validatePerfConfig({ compare: { sameMargin: { jank: 0 } } }), /compare.sameMargin.jank/);
});

test('classify: missing numbers are n/a', () => {
  assert.equal(classify('fullDisplay', row({ delta: null, change: null, head: null }), 5), 'n/a');
});

const iteration = (n: number, metrics: Partial<Metrics>, pass = true, phase: 'warmup' | 'measured' = 'measured'): IterationRecord => ({
  n, phase, run: { pass, ms: 1, steps: [] }, reset: { pass: true, ms: 1, steps: [] }, ready: null,
  metrics: { initialDisplay: null, fullDisplay: null, cpu: null, memory: null, jank: null, hitch: null, ...metrics },
});
const report = (title: string, its: IterationRecord[]): PerfReport => ({
  title, startedAt: '2026-01-01T00:00:00.000Z', durationMs: 1, status: 'passed', device: 'sim', build: 'release', metricSources: [], iterations: { warmup: 0, measured: its.length },
  setup: { steps: [] }, mocks: [], measures: [{ name: 'open', iterations: its, aggregate: aggregate([]), budgets: [] }],
});

test('addLaunch keeps measured, passed iterations per metric as one cluster per launch', () => {
  const side: SideSamples = [];
  addLaunch(side, [report('t', [iteration(0, { fullDisplay: 1 }, true, 'warmup'), iteration(1, { fullDisplay: 100, cpu: 10 }), iteration(2, { fullDisplay: 200 }), iteration(3, { fullDisplay: 999 }, false)])]);
  addLaunch(side, [report('t', [iteration(1, { fullDisplay: 110, cpu: 12 })])]);
  assert.equal(side.length, 1);
  assert.deepEqual(side[0].metrics.fullDisplay, [[100, 200], [110]]);
  assert.deepEqual(side[0].metrics.cpu, [[10], [12]]);
  assert.equal(side[0].metrics.memory, undefined);
});

test('addLaunch keeps one memory value per launch: its highest measured, passed iteration', () => {
  const side: SideSamples = [];
  addLaunch(side, [report('t', [iteration(0, { memory: 500 }, true, 'warmup'), iteration(1, { memory: 110 }), iteration(2, { memory: 225 }), iteration(3, { memory: 212 }), iteration(4, { memory: 900 }, false)])]);
  addLaunch(side, [report('t', [iteration(1, { memory: 120, cpu: 10 }), iteration(2, { cpu: 12 })])]);
  assert.deepEqual(side[0].metrics.memory, [[225], [120]]);
  assert.deepEqual(side[0].metrics.cpu, [[10, 12]], 'other metrics keep every iteration');
});

test('measuredIterations counts iterations, never the one memory value per launch', () => {
  const s: SideSamples = [];
  addLaunch(s, [report('t', [iteration(1, { memory: 110, jank: 2 }), iteration(2, { memory: 225, jank: 3 }), iteration(3, { memory: 212, jank: 1 })])]);
  addLaunch(s, [report('u', [iteration(1, { memory: 120 })])]);
  assert.equal(measuredIterations(s), 3, 'memory comes first here, and a memory-only measure has no iteration count');
});

test('compareSides records the same margin each judged metric was held to', () => {
  const r = compareSides(side(3, 4, 600), side(4, 4, 600), { sameMargins: { ...resolveSameMargins(5), fullDisplay: 9 } });
  const by = (k: string) => r.measures[0].metrics.find((m) => m.metric === k)!;
  assert.equal(by('fullDisplay').sameMargin, 9);
  assert.equal(by('cpu').sameMargin, DEFAULT_SAME_MARGIN_PCT.cpu);
  assert.equal(compareSides(side(3, 4, 600), side(4, 4, 600)).measures[0].metrics.find((m) => m.metric === 'cpu')!.sameMargin, DEFAULT_SAME_MARGIN_PCT.cpu, 'defaults from the threshold');
});

/** A side of `n` launches of 10 iterations of fullDisplay around `center` and cpu around 20. */
const side = (seed: number, n: number, center: number): SideSamples => {
  const r = mulberry32(seed);
  const s: SideSamples = [];
  for (let l = 0; l < n; l++) {
    const off = (r() - 0.5) * 6;
    addLaunch(s, [report('posts', Array.from({ length: 10 }, (_, i) => iteration(i, { fullDisplay: center + off + (r() - 0.5) * 20, cpu: 20 + (r() - 0.5) * 2 })))]);
  }
  return s;
};

test('a deliberately slower head is flagged, an unchanged one is not', () => {
  const slow = compareSides(side(1, 4, 600), side(2, 4, 700));
  const fd = slow.measures[0].metrics.find((m) => m.metric === 'fullDisplay')!;
  assert.equal(fd.verdict, 'regression');
  assert.equal(summarize(slow.measures).verdict, 'regression');
  assert.equal(slow.measures[0].metrics.find((m) => m.metric === 'cpu')!.verdict, 'same');

  const same = compareSides(side(3, 4, 600), side(4, 4, 600));
  assert.equal(summarize(same.measures).verdict, 'ok');
});

test('measures only one build ran are noted, not compared', () => {
  const r = compareSides(side(1, 2, 600), []);
  assert.equal(r.measures.length, 0);
  assert.match(r.notes[0], /only the base build ran it/);
});

test('schedule interleaves base and head', () => {
  assert.deepEqual(schedule(3), ['base', 'head', 'base', 'head', 'base', 'head']);
});

test('conditionWarnings reuses the report comparison: launches on different devices are flagged', () => {
  const meta = (model: string) => ({ profile: { platform: 'ios' as const, model: { value: model }, os: { value: '27' } } }) as unknown as PerfReport['deviceMeta'];
  const a = { ...report('t', []), deviceMeta: meta('iPhone A') };
  const b = { ...report('t', []), deviceMeta: meta('iPhone B') };
  assert.equal(conditionWarnings([{ label: 'base #1', reports: [a] }, { label: 'head #1', reports: [a] }]).length, 0);
  assert.match(conditionWarnings([{ label: 'base #1', reports: [a] }, { label: 'head #1', reports: [b] }])[0], /the compared launches differ in device/);
});

test('compare args', () => {
  assert.deepEqual(parseCompareArgs(['ios', 'posts', '--base', 'main', '--alternations=6', '--threshold', '7.5', '--json']), {
    platform: 'ios', filters: ['posts'], base: 'main', alternations: 6, threshold: 7.5, json: true, rebuild: false, cleanup: false,
  });
  assert.match(parseCompareArgs(['--alternations', '2']) as string, />= 3/);
  assert.equal((parseCompareArgs(['--alternations', 'auto']) as { alternations: unknown }).alternations, 'auto');
  assert.match(parseCompareArgs(['--threshold', '0']) as string, /positive/);
  assert.match(parseCompareArgs(['--base']) as string, /needs a value/);
  assert.match(parseCompareArgs(['--nope']) as string, /unknown option/);
});

test('compare args: two built apps come as a pair and exclude the git options', () => {
  const ok = parseCompareArgs(['--base-app', 'a.apk', '--head-app=b.apk', 'posts']) as { apps: unknown; filters: string[] };
  assert.deepEqual(ok.apps, { base: 'a.apk', head: 'b.apk' });
  assert.deepEqual(ok.filters, ['posts']);
  assert.match(parseCompareArgs(['--base-app', 'a.apk']) as string, /--base-app needs --head-app too/);
  assert.match(parseCompareArgs(['--head-app', 'a.apk']) as string, /--head-app needs --base-app too/);
  assert.match(parseCompareArgs(['--base-app=', '--head-app=']) as string, /--base-app needs the path of a build/);
  assert.match(parseCompareArgs(['--base-app', 'a.apk', '--head-app=']) as string, /--head-app needs the path of a build/);
  for (const flag of [['--base', 'main'], ['--rebuild'], ['--cleanup']]) assert.match(parseCompareArgs(['--base-app', 'a.apk', '--head-app', 'b.apk', ...flag]) as string, new RegExp(`^${flag[0]} is for builds made from git`));
});

test('describeSide: a commit by its short sha, a built app by its content hash', () => {
  assert.equal(describeSide({ ref: 'main', sha: 'abcdef0123456' }), 'main @ abcdef012');
  assert.equal(describeSide({ ref: 'out/base.apk', sha: 'abcdef0123456', app: true }), 'out/base.apk (sha256 abcdef012)');
});

test('launches that had to be run again are always said, per side', () => {
  assert.deepEqual(failedLaunchWarnings([]), []);
  const warnings = failedLaunchWarnings([
    { side: 'head', n: 1, problems: ['posts: app crashed'], log: 'head-1.log' },
    { side: 'head', n: 3, problems: ['posts: timeout'], log: 'head-3.log' },
    { side: 'base', n: 2, problems: ['posts: timeout'], log: 'base-2.log' },
  ]);
  assert.deepEqual(warnings, [
    '1 base launch failed and was run again, not counted: base #2 (posts: timeout)',
    '2 head launches failed and were run again, not counted: head #1 (posts: app crashed), head #3 (posts: timeout)',
  ]);
});

test('a metric only some launches reported is said; one a whole side lacks is left to compareSides', () => {
  const launch = (s: 'base' | 'head', n: number, metrics: Partial<Metrics>) => {
    const samples: SideSamples = [];
    addLaunch(samples, [report('posts', [iteration(0, metrics)])]);
    return { side: s, n, samples };
  };
  const full = { cpu: 20, fullDisplay: 100 };
  assert.deepEqual(missingMetricWarnings([launch('base', 1, full), launch('head', 1, full)]), []);
  assert.deepEqual(missingMetricWarnings([launch('base', 1, full), launch('head', 1, full), launch('base', 2, { cpu: 20 }), launch('head', 2, full)]), ["'posts' › open: fullDisplay is missing from base #2; its verdict uses the other launches only"]);
  assert.deepEqual(missingMetricWarnings([launch('base', 1, full), launch('head', 1, { cpu: 20 })]), []);
});

test('perf.config compare section is validated', () => {
  assert.deepEqual(validatePerfConfig({ compare: { base: 'main', alternations: 5, threshold: 3 } }).compare, { base: 'main', alternations: 5, threshold: 3 });
  assert.throws(() => validatePerfConfig({ compare: { alternations: 2 } }), /compare.alternations/);
  assert.deepEqual(validatePerfConfig({ compare: { alternations: { min: 3, max: 8 }, waitFor: ['cpu'] } }).compare, { alternations: { min: 3, max: 8 }, waitFor: ['cpu'] });
  assert.throws(() => validatePerfConfig({ compare: { alternations: { min: 6, max: 4 } } }), /max must be >= min/);
  assert.throws(() => validatePerfConfig({ compare: { waitFor: ['fps'] } }), /compare.waitFor/);
  assert.throws(() => validatePerfConfig({ compare: { nope: 1 } }), /compare.nope/);
});

test('runsNotes names every selected test whose perf.runs(n > 1) compare ignores', () => {
  const notes = runsNotes([{ title: 'posts', runs: 5 }, { title: 'feed', runs: 1 }, { title: 'login' }], 4);
  assert.deepEqual(notes, ['posts: perf.runs(5) ignored in compare; using --alternations 4 (4 launches per side)']);
  assert.deepEqual(runsNotes([{ title: 'a' }], 4), []);
});
