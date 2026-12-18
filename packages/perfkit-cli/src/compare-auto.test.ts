import assert from 'node:assert/strict';
import test from 'node:test';
import { compareSides, provenSame, summarize, type MeasureVerdict, type MetricVerdict, type SideSamples, type StatRow } from './compare.ts';
import type { AutoConfig, AutoStep } from './compare-auto.ts';
import { NULL_SPECS, nullSimulation, runAuto, sideOf, type Specs } from './compare-auto.sim.ts';
import { alternationsError, resolveAlternations, waitForError } from './compare-settings.ts';
import type { MetricKey } from './metrics.ts';

const metricOf = (measures: MeasureVerdict[] | undefined, k: MetricKey): MetricVerdict => measures!.flatMap((m) => m.metrics).find((v) => v.metric === k)!;
const CFG: AutoConfig = { min: 3, max: 10, threshold: 5 };
/** A screen that is tight on fullDisplay and cpu, noisy on jank. */
const tight = (fullDisplay: number): Specs => ({ fullDisplay: { center: fullDisplay, launchSd: 4, iterSd: 8 }, cpu: { center: 20, launchSd: 0.1, iterSd: 0.2 } });

test('a clear change and a clear non-change are both decided at min: stop after 3 pairs', () => {
  const { step, pairs } = runAuto(sideOf(1, 10, tight(600)), sideOf(2, 10, tight(700)), CFG);
  assert.equal(pairs, 3);
  assert.equal(step.stop, 'all decided');
  assert.equal(`${step.decided}/${step.total}`, '2/2');
  const fd = metricOf(step.measures, 'fullDisplay');
  assert.equal(fd.verdict, 'regression');
  assert.equal(fd.decidedAt, 3);
  const cpu = metricOf(step.measures, 'cpu');
  assert.equal(cpu.verdict, 'same');
  assert.equal(cpu.decidedAt, 3, 'proven same');
  assert.equal(summarize(step.measures!).verdict, 'regression');
});

test('a noisy metric runs to max and ends unclear, undecided', () => {
  const noisy: Specs = { ...tight(600), jank: { center: 10, launchSd: 4, iterSd: 3 } };
  const head: Specs = { ...tight(600), jank: { center: 11.5, launchSd: 4, iterSd: 3 } };
  const { step, pairs, history } = runAuto(sideOf(3, 10, noisy), sideOf(4, 10, head), CFG);
  assert.equal(pairs, 10);
  assert.equal(step.stop, 'max reached');
  const hitch = metricOf(step.measures, 'jank');
  assert.equal(hitch.verdict, 'inconclusive');
  assert.equal(hitch.decidedAt, null);
  assert.equal(hitch.confidence, 0.95, 'the check at max is at 95%');
  assert.equal(metricOf(step.measures, 'cpu').decidedAt, 3, 'the quiet metrics were decided early');
  assert.deepEqual(history.slice(0, -1).map((h) => `${h.decided}/${h.total}`), Array(7).fill('2/3'), 'progress counts decided metrics after each pair');
  assert.equal(step.decided, 2);
});

test('waitFor: a noisy metric outside the list does not hold the run, but is still reported', () => {
  const noisy: Specs = { ...tight(600), jank: { center: 10, launchSd: 4, iterSd: 3 } };
  const head: Specs = { ...tight(600), jank: { center: 11.5, launchSd: 4, iterSd: 3 } };
  const { step, pairs } = runAuto(sideOf(3, 10, noisy), sideOf(4, 10, head), { ...CFG, waitFor: ['fullDisplay', 'cpu'] });
  assert.equal(pairs, 3);
  assert.equal(step.stop, 'all decided');
  assert.equal(`${step.decided}/${step.total}`, '2/2');
  const hitch = metricOf(step.measures, 'jank');
  assert.ok(hitch, 'reported');
  assert.equal(hitch.verdict, 'inconclusive');
  assert.equal(hitch.decidedAt, null);
});

test('a decided metric is locked: later data is kept in `latest` but never changes its verdict', () => {
  const baseSpec: Specs = { ...tight(600), jank: { center: 10, launchSd: 4, iterSd: 3 } };
  const base = sideOf(5, 10, baseSpec);
  // the first 3 head launches are 15% slower on fullDisplay; the rest are as fast as the base, so with every pair the picture reverses
  const early = sideOf(6, 3, { ...baseSpec, fullDisplay: { center: 690, launchSd: 4, iterSd: 8 }, jank: { center: 11.5, launchSd: 4, iterSd: 3 } });
  const late = sideOf(7, 7, { ...baseSpec, fullDisplay: { center: 600, launchSd: 4, iterSd: 8 }, jank: { center: 11.5, launchSd: 4, iterSd: 3 } });
  const head: SideSamples = [{ ...early[0], metrics: Object.fromEntries(Object.entries(early[0].metrics).map(([k, c]) => [k, [...c, ...late[0].metrics[k as MetricKey]!]])) }];
  const { step, pairs, history } = runAuto(base, head, CFG);
  assert.equal(pairs, 10, 'jank keeps it running');
  const fd = metricOf(step.measures, 'fullDisplay');
  assert.equal(fd.verdict, 'regression');
  assert.equal(fd.decidedAt, 3);
  assert.equal(fd.confidence, 0.995);
  const now = compareSides(base, head).measures[0].metrics.find((m) => m.metric === 'fullDisplay')!;
  assert.notEqual(now.verdict, 'regression', 'with all 10 pairs the same metric would not read as a regression');
  assert.ok(fd.latest && fd.latest.samples.head === 100, 'every pair is saved');
  assert.equal(fd.latest.p50.head, now.p50.head);
  assert.equal(fd.p50.head! > 650, true, 'the verdict keeps the numbers it was decided on');
  assert.equal(history.at(-1)!.decided, 2);
});

test('provenSame: the interval inside ±threshold, or inside the unit floor for a change under it', () => {
  const row = (over: Partial<StatRow>): StatRow => ({ base: 100, head: 101, delta: 1, pct: 1, change: 'worse', ci: { lo: -3, hi: 4 }, ciUnit: 'pct', significant: false, ...over });
  assert.equal(provenSame('fullDisplay', row({}), 5), true);
  assert.equal(provenSame('fullDisplay', row({ ci: { lo: -3, hi: 15 } }), 5), false, 'a wide interval is not proof');
  assert.equal(provenSame('fullDisplay', row({ ci: null }), 5), false);
  // 2 ms of a 4 ms display time is 50%, but under the 10 ms floor and with an interval of ±3 ms: proven same
  assert.equal(provenSame('fullDisplay', row({ base: 4, head: 6, delta: 2, pct: 50, ci: { lo: -50, hi: 75 } }), 5), true);
  assert.equal(provenSame('fullDisplay', row({ base: 4, head: 6, delta: 2, pct: 50, ci: { lo: -50, hi: 400 } }), 5), false);
  assert.equal(provenSame('cpu', row({ base: 0, head: 0.2, delta: 0.2, pct: null, ci: { lo: -0.5, hi: 0.6 }, ciUnit: 'abs' }), 5), true);
  assert.equal(provenSame('cpu', row({ base: 0, head: 0.2, delta: 0.2, pct: null, ci: { lo: -0.5, hi: 2 }, ciUnit: 'abs' }), 5), false);
});

test('alternations setting: auto by default, flag over config, auto defaults 3 to 10, config { min, max } used by --alternations auto', () => {
  assert.deepEqual(resolveAlternations(undefined, undefined), { mode: 'auto', min: 3, max: 10 });
  assert.deepEqual(resolveAlternations(undefined, 4), { mode: 'fixed', n: 4 });
  assert.deepEqual(resolveAlternations(6, 'auto'), { mode: 'fixed', n: 6 });
  assert.deepEqual(resolveAlternations('auto', undefined), { mode: 'auto', min: 3, max: 10 });
  assert.deepEqual(resolveAlternations('auto', 5), { mode: 'auto', min: 3, max: 10 });
  assert.deepEqual(resolveAlternations('auto', { min: 4, max: 6 }), { mode: 'auto', min: 4, max: 6 });
  assert.deepEqual(resolveAlternations(undefined, { max: 7 }), { mode: 'auto', min: 3, max: 7 });
  assert.deepEqual(resolveAlternations(undefined, 'auto'), { mode: 'auto', min: 3, max: 10 });
  assert.equal(alternationsError(5), undefined);
  assert.equal(alternationsError({ min: 3, max: 3 }), undefined);
  assert.match(alternationsError(2)!, />= 3/);
  assert.match(alternationsError({ min: 2 })!, /min must be an integer >= 3/);
  assert.match(alternationsError({ min: 5, max: 4 })!, /max must be >= min/);
  assert.match(alternationsError({ max: 2 })!, /max must be an integer >= 3/);
  assert.match(alternationsError({ lo: 3 })!, /unknown key/);
  assert.match(alternationsError('many')!, /"auto"/);
  assert.equal(waitForError(['cpu', 'fullDisplay']), undefined);
  assert.match(waitForError(['cpu', 'fps'])!, /metric keys/);
  assert.match(waitForError([])!, /non-empty/);
});

/**
 * Null simulation: both sides drawn from the same distributions, so every regression is a false alarm. Full-size run (1000 seeds, 10 launches
 * of 10 iterations; fullDisplay, cpu and jank noisy, hitch informational; `nullSimulation` in compare-auto.sim.ts), seeds 1000-1999, any metric
 * flagged REGRESSION: auto 4.2%, fixed 3 pairs 7.8%, fixed 4 pairs 4.9%, fixed 10 pairs 1.9%. Verdict mix over the 3000 judged metrics: auto
 * 1.4% regression, 1.1% improved, 32.9% same, 64.6% unclear. A 30-seed run is too small to rank them, so this one only guards
 * against a gross inflation (the peeks at 99.5% must not push auto mode far above what fixed mode flags).
 */
test('null simulation: auto mode stays near the false-alarm rate of fixed mode at 95%', () => {
  const r = nullSimulation(30, 1, NULL_SPECS, [3, 4, 10], CFG);
  console.log(`null simulation, ${r.seeds} seeds, any metric flagged REGRESSION: auto ${r.auto} (mean ${r.autoMeanPairs.toFixed(1)} pairs), fixed 3 pairs ${r.fixed[3]}, fixed 4 pairs ${r.fixed[4]}, fixed 10 pairs ${r.fixed[10]}`);
  assert.ok(r.auto <= Math.max(r.fixed[3], r.fixed[4]) + 2, `auto ${r.auto} vs fixed(3) ${r.fixed[3]}, fixed(4) ${r.fixed[4]}`);
});

test('hitch is informational: shown, never judged, never waited for, not counted', () => {
  const noisy: Specs = { ...tight(600), hitch: { center: 100, launchSd: 40, iterSd: 30 } };
  const head: Specs = { ...tight(700), hitch: { center: 250, launchSd: 40, iterSd: 30 } };
  const { step, pairs } = runAuto(sideOf(3, 10, noisy), sideOf(4, 10, head), CFG);
  assert.equal(pairs, 3, 'a hitch that never settles does not hold the run');
  assert.equal(`${step.decided}/${step.total}`, '2/2');
  const hitch = metricOf(step.measures, 'hitch');
  assert.equal(hitch.verdict, 'informational');
  assert.ok(hitch.p50.delta! > 100, 'the numbers are still there');
  assert.equal(hitch.decidedAt, null);
  const { verdict, counts } = summarize(step.measures!);
  assert.equal(verdict, 'regression', 'fullDisplay regressed');
  assert.equal(counts.regression + counts.same + counts.inconclusive + counts.improvement + counts['n/a'], 2, 'hitch is not counted');
  // fixed mode: a hitch that doubled alone does not fail the compare
  const only = compareSides(sideOf(3, 4, { hitch: noisy.hitch! }), sideOf(4, 4, { hitch: { center: 250, launchSd: 5, iterSd: 5 } }));
  assert.equal(only.measures[0].metrics[0].verdict, 'informational');
  assert.equal(summarize(only.measures).verdict, 'ok');
  assert.match(waitForError(['cpu', 'hitch'])!, /cannot list hitch: it is informational/);
});

test('app start: cpu, replaced by cpuTime there, is informational and does not hold the run', () => {
  const start = (display: number): Specs => ({
    initialDisplay: { center: display, launchSd: 3, iterSd: 5 },
    cpu: { center: 120, launchSd: 15, iterSd: 10 }, // as unsettled as a start's cpu is (it swings with the window's end)
    cpuTime: { center: 300, launchSd: 2, iterSd: 4 },
  });
  const { step, pairs } = runAuto(sideOf(5, 10, start(500)), sideOf(6, 10, start(200)), CFG);
  assert.equal(pairs, 3);
  assert.equal(`${step.decided}/${step.total}`, '2/2');
  assert.equal(metricOf(step.measures, 'cpu').verdict, 'informational');
  assert.equal(metricOf(step.measures, 'cpuTime').verdict, 'same');
  assert.equal(summarize(step.measures!).verdict, 'ok');
});
