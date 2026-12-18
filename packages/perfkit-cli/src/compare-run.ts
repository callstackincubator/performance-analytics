/**
 * `perfkit-cli compare` orchestration: get the two builds, then alternate them on one device and run the contracts per launch.
 *
 * Design (see README "Comparing against a base"):
 * - the two builds come from compare-source.ts: the base commit and the working tree built here, or two finished apps. Either way both bundle
 *   the same mocks and run the same contracts, so only the app code differs.
 * - each build is re-installed in place before each of its launches (compare-device.ts): seconds, not a rebuild.
 * - each launch is a normal `perfkit-cli run --runs 1` child process (fresh app launch, warmup + measured iterations, environment and device
 *   state handling as always) that writes its reports into its own directory; the verdict reads those reports.
 * - each test is judged on its own (compare-launch.ts): the tests of a launch that did not measure everything run once more. A test that still
 *   fails has failed that launch, which alone decides nothing. Failing most launches of the head build (at least two) fails the compare like
 *   a regression; failing most launches of the base build, or both builds in one pair, means it could not run. Either way it runs no more
 *   and the other tests go on; with no test left to compare (and none failing on head only) there is no verdict.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CompareArgs } from './args.ts';
import { loadPerfConfig } from './build.ts';
import {
  addLaunch, attachLaunches, CompareError, compareSides, conditionWarnings, CONFIDENCE, DEFAULT_THRESHOLD_PCT, failedLaunchWarnings, MIN_ABS_DELTA, missingMetricWarnings, nothingToJudge, runsNotes, summarize,
  type CompareSummary, type LaunchSamples, type MeasureVerdict, type SideSamples, type TestOutcome,
} from './compare.ts';
import { autoStep, INTERIM_CONFIDENCE, newAutoState, type AutoStep } from './compare-auto.ts';
import { installArtifact, verifyInstalled } from './compare-device.ts';
import { renderCompareHtml } from './compare-html.ts';
import { launchWithRetry, testTracker, type FailedTest } from './compare-launch.ts';
import { maxLaunches, resolveAlternations } from './compare-settings.ts';
import { followTests, progressFromEnv } from './progress.ts';
import { appSource, gitSource, type CompareSource, type Side } from './compare-source.ts';
import { colorFor, launchLine, outcomeLine, painter, progress, renderHeader, renderResult, stepLine } from './compare-ui.ts';
import { targetsOf } from './device-switch.ts';
import { configuredBundleId, e2eConfigName } from './e2e-config.ts';
import { detectPlatforms } from './init.ts';
import { runInstalledApp, type InstalledAppRun } from './installed-app.ts';
import { filterContracts, loadAllContracts } from './manifest.ts';
import { reportDir, type PerfReport } from './report.ts';
import { readReports, resolveDevice, runCli, tail } from './run-child.ts';
import { titleGrepArgs } from './title-grep.ts';
import type { ContractTest } from './manifest.ts';

/** Progress output (stderr). Set per run by `runCompare`: colour follows the stream and `--json`. */
let ui = progress(process.stderr, painter(false), false);
const say = (m: string) => ui.line(m);

/** Measured iterations of a side, all launches pooled. */
const iterationsOf = (side: SideSamples): number => side.reduce((t, e) => t + (Object.values(e.metrics)[0]?.flat().length ?? 0), 0);

/** The launch order: base, head, base, head, ... (ABAB). */
export const schedule = (alternations: number): Side[] => Array.from({ length: alternations * 2 }, (_, i) => (i % 2 === 0 ? 'base' : 'head'));

export type CompareTarget = { platform: 'ios' | 'android'; appId: string; target: string; configText: string };

/** The app and the e2e target a compare measures: the platform asked for, else the builds' own, else the project's only one. */
export function compareTarget(root: string, wanted: 'ios' | 'android' | undefined, source: Pick<CompareSource, 'platform'>): CompareTarget {
  if (wanted && source.platform && wanted !== source.platform) throw new CompareError(`'${wanted}' was asked for, but --base-app and --head-app are ${source.platform} builds`);
  const platforms = detectPlatforms(root);
  const platform = wanted ?? source.platform ?? (platforms.length === 1 ? platforms[0] : undefined);
  if (!platform) throw new CompareError(`this project has ${platforms.join(' and ')} targets: name one (perfkit-cli compare ios|android)`);
  const appId = configuredBundleId(root, platform);
  const configName = e2eConfigName(root);
  if (!appId || !configName) throw new CompareError(`no ${platform} target with app.bundleId in e2e.config.ts`);
  const configText = readFileSync(join(root, configName), 'utf8');
  const target = targetsOf(configText, platform)[0];
  if (!target) throw new CompareError(`e2e.config.ts has no ${platform} target`);
  return { platform, appId, target, configText };
}

const filesOf = (tests: readonly Pick<ContractTest, 'file'>[]): string[] => [...new Set(tests.flatMap((t) => (t.file ? [t.file] : [])))];

/** The end of the log of the last failure, to say why without opening it. */
function lastLog(tests: readonly TestOutcome[], out: string): string {
  const last = tests.flatMap((t) => t.failures ?? []).at(-1);
  if (!last) return '';
  const log = join(out, last.log);
  return `\nlast lines of ${log}:\n${tail(log)}`;
}

export async function runCompare(args: CompareArgs, root: string): Promise<{ summary: CompareSummary; text: string[] }> {
  const paint = painter(colorFor(process.stderr, Boolean(args.json)));
  ui = progress(process.stderr, paint, true);
  const config = await loadPerfConfig(root);
  const plan = resolveAlternations(args.alternations, config?.compare?.alternations);
  const waitFor = config?.compare?.waitFor;
  const threshold = args.threshold ?? config?.compare?.threshold ?? DEFAULT_THRESHOLD_PCT;
  const source = args.apps ? appSource(root, args.apps) : gitSource(root, args, config?.compare?.base);
  const { base, head } = source;
  const { platform, appId, target, configText } = compareTarget(root, args.platform, source);

  // contracts: fail on a bad filter before any build, and run exactly these files in every launch
  const allContracts = await loadAllContracts(root);
  const contracts = filterContracts(allContracts, args.filters);
  delete process.env.PERF_COLLECT_ONLY;
  if (!filesOf(contracts).length) throw new CompareError('no perf contracts selected (performance/*.perf.ts)');
  const live = progressFromEnv();
  live?.starting(contracts.map((t) => t.title));

  for (const n of runsNotes(contracts, plan.mode === 'fixed' ? plan.n : plan)) say(stepLine('warn', n, paint));

  const resolved = await resolveDevice(root, platform, args.device);
  const { device } = resolved;
  const stamp = new Date().toISOString().slice(0, 19).replace(/:/g, '-');
  const out = join(reportDir(root), 'compare', stamp);
  mkdirSync(out, { recursive: true });
  writeFileSync(join(reportDir(root), '.gitignore'), '*\n');
  const sides = { base: [] as { reports: PerfReport[] }[], head: [] as { reports: PerfReport[] }[] };
  const samples: Record<Side, SideSamples> = { base: [], head: [] };
  const perLaunch: LaunchSamples[] = [];
  const launchReports: NonNullable<CompareSummary['launches']> = [];

  for (const l of renderHeader({ base, head, platform, device: device.name, alternations: maxLaunches(plan), auto: plan.mode === 'auto' ? plan : undefined }, paint)) say(l);
  for (const w of source.warnings) say(stepLine('warn', w, paint));
  const builds = await source.prepare({ platform, device, appId, contracts, filters: args.filters, out, ui });

  const tracker = testTracker(contracts.map((t) => t.title));
  const failedLaunches: NonNullable<CompareSummary['failedLaunches']> = [];
  let onDevice: InstalledAppRun | undefined;
  let auto: AutoStep | undefined;
  /** `perfkit-cli run` of exactly `titles`: their files, and a title filter when they are not all of those files' tests. */
  const runArgsOf = (titles: readonly string[]) => {
    const selected = contracts.filter((t) => titles.includes(t.title));
    return ['run', ...filesOf(selected), '--target', target, '--runs', '1', ...titleGrepArgs(allContracts, selected), ...(onDevice?.args ?? [])];
  };
  /** A decided test's samples leave the comparison: it is compared on the launches it measured in, or not at all. */
  const forget = (titles: readonly string[]) => {
    const keep = (s: SideSamples) => s.filter((e) => !titles.includes(e.title));
    samples.base = keep(samples.base);
    samples.head = keep(samples.head);
    for (const l of perLaunch) l.samples = keep(l.samples);
  };
  let total: number | null = plan.mode === 'fixed' ? plan.n * 2 : null;
  let launched = 0;
  /** Runs one launch of `side` with `titles` (retrying the tests that fail, compare-launch.ts) and prints its progress. */
  const runLaunch = async (side: Side, n: number, titles: readonly string[]) => {
    const i = ++launched;
    installArtifact(device, appId, builds[side]);
    verifyInstalled(device, appId, builds[side]);
    let t0 = Date.now();
    let retry = 0;
    const finish = (ok: boolean, detail?: string) => ui.line(launchLine(i, total, side, n, paint, { ok, ms: Date.now() - t0, detail }));
    const result = await launchWithRetry(`${side}-${n}`, titles, {
      run: async (name, attemptTitles) => {
        t0 = Date.now();
        ui.running(launchLine(i, total, side, n, paint));
        // a launch past the planned ones only confirms a failure: it has no place in `of`
        live?.launch({ side, n, of: plan.mode === 'fixed' && n <= plan.n ? plan.n : null, retry: retry++ });
        const dir = join(out, name);
        const testsFile = join(out, `${name}.progress.jsonl`);
        const stopFollowing = live && followTests(testsFile, live.running);
        const env = { PERFKIT_REPORT_DIR: dir, ...(live ? { PERFKIT_PROGRESS_FILE: testsFile } : {}), ...onDevice?.env };
        const status = await runCli(runArgsOf(attemptTitles), { cwd: root, env, logFile: join(out, `${name}.log`) }).finally(() => stopFollowing?.());
        return { status, reports: readReports(dir) };
      },
      onFailed: (f, willRetry) => finish(false, `${f.problems.join('; ')}${willRetry ? ` · running ${f.problems.length === 1 ? 'it' : 'them'} again` : ''}`),
    });
    failedLaunches.push(...result.failed.map((f) => ({ side, n, problems: f.problems, log: `${f.name}.log` })));
    return { ...result, finish };
  };
  /**
   * Records a launch with the tests it ran; a test it decides leaves the comparison, and is said. `measured` are the tests whose
   * samples it adds to the comparison, for the live progress: none for a launch that only confirms a failure.
   */
  const settle = (side: Side, n: number, ran: readonly string[], failures: readonly FailedTest[], measured: readonly string[]) => {
    const decided = tracker.record({ side, n, ran }, failures.map((f) => ({ title: f.title, error: f.problem, log: `${f.attempt}.log` })));
    forget(decided);
    live?.launched(side, measured, tracker.outcomes().filter((o) => decided.includes(o.title)));
    for (const t of tracker.outcomes().filter((o) => decided.includes(o.title))) say(stepLine(t.status === 'failed-on-head' ? false : 'warn', outcomeLine(t), paint));
  };
  try {
    if (args.device) onDevice = runInstalledApp(root, configText, resolved);
    const autoState = newAutoState();
    for (let pair = 1; pair <= maxLaunches(plan) && tracker.active().length; pair++) {
      for (const side of ['base', 'head'] as const) {
        const n = pair;
        const ran = tracker.active();
        const { reports, attempts, failures, finish } = await runLaunch(side, n, ran);
        const measured: SideSamples = [];
        addLaunch(measured, reports);
        sides[side].push({ reports });
        perLaunch.push({ side, n, samples: measured });
        if (attempts.length) launchReports.push({ side, n, report: `${attempts[0]}/index.html` });
        addLaunch(samples[side], reports);
        settle(side, n, ran, failures, reports.map((r) => r.title));
        if (!reports.length) continue;
        const iterations = `${measured.reduce((t, e) => t + (Object.values(e.metrics)[0]?.flat().length ?? 0), 0)} iterations measured`;
        // auto mode: after each pair from `min` on, look at which metrics are decided (and stop when the awaited ones all are)
        if (plan.mode === 'auto' && side === 'head' && pair >= plan.min) {
          auto = autoStep(samples.base, samples.head, pair, { min: plan.min, max: plan.max, threshold, waitFor }, autoState);
          finish(true, `${iterations} · decided ${auto.decided}/${auto.total}`);
          if (auto.stop) break;
        } else finish(true, iterations);
      }
      if (auto?.stop) break;
    }
    // a test one more failed launch would decide gets that launch now; it only decides, its samples are not compared (the launches stay paired)
    const confirm = tracker.toConfirm();
    if (total !== null && confirm.length) total = launched + confirm.length;
    for (const { side, titles } of confirm) {
      const n = sides[side].length + 1;
      const { reports, failures, finish } = await runLaunch(side, n, titles);
      settle(side, n, titles, failures, []);
      if (reports.length) finish(true, `to confirm ${titles.map((t) => `'${t}'`).join(', ')}, not compared`);
    }
  } finally {
    live?.close();
    onDevice?.remove();
    // leave the device with the head build
    try {
      installArtifact(device, appId, builds.head);
    } catch {}
    source.cleanup();
  }

  const tests = tracker.outcomes();
  const compared = new Set(tests.filter((t) => t.status === 'compared').map((t) => t.title));
  // without a test to compare, and none that fails on head only, there is no verdict: say why for each test
  if (nothingToJudge(tests)) {
    throw new CompareError(`no test could be compared:\n${tests.map((t) => `  ${outcomeLine(t)}`).join('\n')}${lastLog(tests, out)}`, tests);
  }
  let measures: MeasureVerdict[];
  let notes: string[];
  if (auto?.measures) ({ measures, notes } = { measures: auto.measures, notes: auto.notes ?? [] });
  else ({ measures, notes } = compareSides(samples.base, samples.head, { threshold }));
  // auto mode may have locked a verdict for a test that failed later
  measures = measures.filter((m) => compared.has(m.title));
  attachLaunches(measures, perLaunch);
  const { verdict, counts } = summarize(measures, tests);
  const warnings = [
    ...source.warnings,
    ...failedLaunchWarnings(failedLaunches),
    ...missingMetricWarnings(perLaunch),
    ...conditionWarnings([...sides.base.map((l, i) => ({ label: `base #${i + 1}`, reports: l.reports })), ...sides.head.map((l, i) => ({ label: `head #${i + 1}`, reports: l.reports }))]),
    ...notes,
    ...(compared.size && measures.every((m) => !m.metrics.length) ? ['no metric had samples on both builds: nothing was compared'] : []),
  ];
  const summary: CompareSummary = {
    schema: 1,
    verdict,
    counts,
    threshold: { pct: threshold, stat: 'p50', confidence: CONFIDENCE, minAbsDelta: MIN_ABS_DELTA },
    base,
    head,
    platform,
    device: device.name,
    alternations: sides.head.length,
    ...(plan.mode === 'auto' && auto?.stop ? { adaptive: { min: plan.min, max: plan.max, waitFor: waitFor ? [...waitFor] : ('all' as const), stop: auto.stop, interimConfidence: INTERIM_CONFIDENCE } } : {}),
    iterations: { base: iterationsOf(samples.base), head: iterationsOf(samples.head) },
    launches: launchReports,
    ...(failedLaunches.length ? { failedLaunches } : {}),
    warnings,
    tests,
    measures,
  };
  writeFileSync(join(out, 'compare.json'), JSON.stringify(summary, null, 2) + '\n');
  writeFileSync(join(out, 'index.html'), renderCompareHtml(summary));
  const text = renderResult(summary, summary.iterations, join(out, 'compare.json'), painter(colorFor(process.stdout, Boolean(args.json))), join(out, 'index.html'));
  return { summary, text };
}
