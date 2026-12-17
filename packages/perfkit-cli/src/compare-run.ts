/**
 * `perfkit-cli compare` orchestration: get the two builds, then alternate them on one device and run the contracts per launch.
 *
 * Design (see README "Comparing against a base"):
 * - the two builds come from compare-source.ts: the base commit and the working tree built here, or two finished apps. Either way both bundle
 *   the same mocks and run the same contracts, so only the app code differs.
 * - each build is re-installed in place before each of its launches (compare-device.ts): seconds, not a rebuild.
 * - each launch is a normal `perfkit-cli run --runs 1` child process (fresh app launch, warmup + measured iterations, environment and device
 *   state handling as always) that writes its reports into its own directory; the verdict reads those reports.
 * - a launch that did not measure every test completely is thrown away and run once more (compare-launch.ts); failing twice ends the compare.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CompareArgs } from './args.ts';
import { loadPerfConfig } from './build.ts';
import {
  addLaunch, attachLaunches, CompareError, compareSides, conditionWarnings, CONFIDENCE, DEFAULT_THRESHOLD_PCT, failedLaunchWarnings, MIN_ABS_DELTA, missingMetricWarnings, runsNotes, summarize,
  type CompareSummary, type LaunchSamples, type MeasureVerdict, type SideSamples,
} from './compare.ts';
import { autoStep, INTERIM_CONFIDENCE, newAutoState, type AutoStep } from './compare-auto.ts';
import { installArtifact, verifyInstalled } from './compare-device.ts';
import { renderCompareHtml } from './compare-html.ts';
import { launchWithRetry } from './compare-launch.ts';
import { maxLaunches, resolveAlternations } from './compare-settings.ts';
import { appSource, gitSource, type CompareSource, type Side } from './compare-source.ts';
import { colorFor, launchLine, painter, progress, renderHeader, renderResult, stepLine } from './compare-ui.ts';
import { targetsOf } from './device-switch.ts';
import { configuredBundleId, e2eConfigName } from './e2e-config.ts';
import { detectPlatforms } from './init.ts';
import { runInstalledApp, type InstalledAppRun } from './installed-app.ts';
import { filterContracts, loadAllContracts } from './manifest.ts';
import { reportDir, type PerfReport } from './report.ts';
import { readReports, resolveDevice, runCli, tail } from './run-child.ts';
import { titleGrepArgs } from './title-grep.ts';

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
  const grep = titleGrepArgs(allContracts, contracts);
  delete process.env.PERF_COLLECT_ONLY;
  const files = [...new Set(contracts.flatMap((t) => (t.file ? [t.file] : [])))];
  if (!files.length) throw new CompareError('no perf contracts selected (performance/*.perf.ts)');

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

  const expected = contracts.map((t) => t.title);
  const failedLaunches: NonNullable<CompareSummary['failedLaunches']> = [];
  let onDevice: InstalledAppRun | undefined;
  let auto: AutoStep | undefined;
  const runArgs = ['run', ...files, '--target', target, '--runs', '1', ...grep];
  try {
    if (args.device) {
      onDevice = runInstalledApp(root, configText, resolved);
      runArgs.push(...onDevice.args);
    }
    const autoState = newAutoState();
    const total = plan.mode === 'fixed' ? plan.n * 2 : null;
    for (let pair = 1; pair <= maxLaunches(plan); pair++) {
      for (const [k, side] of (['base', 'head'] as const).entries()) {
        const i = (pair - 1) * 2 + k + 1;
        const n = pair;
        installArtifact(device, appId, builds[side]);
        verifyInstalled(device, appId, builds[side]);
        let t0 = Date.now();
        const finish = (ok: boolean, detail?: string) => ui.line(launchLine(i, total, side, n, paint, { ok, ms: Date.now() - t0, detail }));
        const logOf = (name: string) => join(out, `${name}.log`);
        const { name, reports, failed } = await launchWithRetry(`${side}-${n}`, expected, {
          run: async (name) => {
            t0 = Date.now();
            ui.running(launchLine(i, total, side, n, paint));
            const dir = join(out, name);
            const status = await runCli(runArgs, { cwd: root, env: { PERFKIT_REPORT_DIR: dir, ...onDevice?.env }, logFile: logOf(name) });
            return { status, reports: readReports(dir) };
          },
          onFailed: (f, willRetry) => finish(false, `${f.problems.join('; ')}${willRetry ? ' · running it again' : ''}`),
        });
        failedLaunches.push(...failed.map((f) => ({ side, n, problems: f.problems, log: `${f.name}.log` })));
        // a side that cannot be measured has no verdict: say why, do not compare what is left
        if (!reports) {
          const log = logOf(failed[failed.length - 1].name);
          throw new CompareError(`the ${side} launch #${n} failed ${failed.length} times:\n${failed.map((f) => `  ${f.name}: ${f.problems.join('; ')}`).join('\n')}\nlast lines of ${log}:\n${tail(log)}`);
        }
        const measured: SideSamples = [];
        addLaunch(measured, reports);
        sides[side].push({ reports });
        perLaunch.push({ side, n, samples: measured });
        launchReports.push({ side, n, report: `${name}/index.html` });
        addLaunch(samples[side], reports);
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
  } finally {
    onDevice?.remove();
    // leave the device with the head build
    try {
      installArtifact(device, appId, builds.head);
    } catch {}
    source.cleanup();
  }

  let measures: MeasureVerdict[];
  let notes: string[];
  if (auto?.measures) ({ measures, notes } = { measures: auto.measures, notes: auto.notes ?? [] });
  else ({ measures, notes } = compareSides(samples.base, samples.head, { threshold }));
  attachLaunches(measures, perLaunch);
  const { verdict, counts } = summarize(measures);
  const warnings = [
    ...source.warnings,
    ...failedLaunchWarnings(failedLaunches),
    ...missingMetricWarnings(perLaunch),
    ...conditionWarnings([...sides.base.map((l, i) => ({ label: `base #${i + 1}`, reports: l.reports })), ...sides.head.map((l, i) => ({ label: `head #${i + 1}`, reports: l.reports }))]),
    ...notes,
    ...(measures.every((m) => !m.metrics.length) ? ['no metric had samples on both builds: nothing was compared'] : []),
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
    measures,
  };
  writeFileSync(join(out, 'compare.json'), JSON.stringify(summary, null, 2) + '\n');
  writeFileSync(join(out, 'index.html'), renderCompareHtml(summary));
  const text = renderResult(summary, summary.iterations, join(out, 'compare.json'), painter(colorFor(process.stdout, Boolean(args.json))), join(out, 'index.html'));
  return { summary, text };
}
