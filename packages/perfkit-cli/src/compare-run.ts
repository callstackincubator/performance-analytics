/**
 * `perfkit-cli compare` orchestration: build head and base once each, then alternate them on one device and run the contracts per launch.
 *
 * Design (see README "Comparing against a base"):
 * - head = the working tree as it is; base = a git worktree of the base commit with the HEAD's contracts, fixtures and configs copied in,
 *   so both builds bundle the same mocks and run the same contracts and only the app code differs.
 * - both builds are captured after `perfkit-cli build` and re-installed in place before each launch (compare-device.ts): seconds, not a rebuild.
 * - each launch is a normal `perfkit-cli run --runs 1` child process (fresh app launch, warmup + measured iterations, environment and device
 *   state handling as always) that writes its reports into its own directory; the verdict reads those reports.
 * - a launch that did not measure every test completely is thrown away and run once more (compare-launch.ts); failing twice ends the compare.
 */
import { spawn } from 'node:child_process';
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { realpathSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import type { CompareArgs } from './args.ts';
import { loadPerfConfig } from './build.ts';
import {
  addLaunch, attachLaunches, compareSides, conditionWarnings, DEFAULT_THRESHOLD_PCT, CONFIDENCE, failedLaunchWarnings, MIN_ABS_DELTA, missingMetricWarnings, runsNotes, summarize,
  type CompareSummary, type LaunchSamples, type MeasureVerdict, type SideSamples,
} from './compare.ts';
import { autoStep, INTERIM_CONFIDENCE, newAutoState, type AutoStep } from './compare-auto.ts';
import { maxLaunches, resolveAlternations } from './compare-settings.ts';
import { renderCompareHtml } from './compare-html.ts';
import { launchWithRetry } from './compare-launch.ts';
import { colorFor, launchLine, painter, progress, renderHeader, renderResult, stepLine } from './compare-ui.ts';
import { artifactDir, artifactExists, captureInstalled, installArtifact, type Artifact, type CompareDevice } from './compare-device.ts';
import { contractsFingerprint, copyContracts, ensureWorktree, headInfo, prepareDeps, projectInWorktree, removeWorktree, repoRootOf, resolveBase, worktreeDir } from './compare-git.ts';
import { overrideDevice, targetsOf } from './device-switch.ts';
import { configuredBundleId, DEVICE_OVERRIDE_ENV, e2eConfigName, readConfiguredDevices } from './e2e-config.ts';
import { detectPlatforms } from './init.ts';
import { filterContracts, loadAllContracts } from './manifest.ts';
import { reportDir, type PerfReport } from './report.ts';
import { readReports, resolveDevice, runCli, tail } from './run-child.ts';
import { titleGrepArgs } from './title-grep.ts';

/** Progress output (stderr). Set per run by `runCompare`: colour follows the stream and `--json`. */
let ui = progress(process.stderr, painter(false), false);
const say = (m: string) => ui.line(m);

/** Measured iterations of a side, all launches pooled. */
const iterationsOf = (side: SideSamples): number => side.reduce((t, e) => t + (Object.values(e.metrics)[0]?.flat().length ?? 0), 0);

/** A failure that exits 2 (could not compare), as opposed to a verdict. */
export class CompareError extends Error {}

type Side = 'base' | 'head';

/** The launch order: base, head, base, head, ... (ABAB). */
export const schedule = (alternations: number): Side[] => Array.from({ length: alternations * 2 }, (_, i) => (i % 2 === 0 ? 'base' : 'head'));

/** Builds the app of `project` for the device (a `perfkit-cli build` child, as the user would run it) and saves what it installed. */
async function buildAndCapture(label: string, project: string, worktree: { head: string; base: string } | undefined, platform: 'ios' | 'android', device: CompareDevice, appId: string, filters: string[], out: string, logFile: string): Promise<Artifact> {
  const { paint } = ui;
  ui.running(stepLine('skip', `building ${label} …`, paint, { detail: logFile }));
  const since = Date.now();
  const status = await runCli(['build', platform, ...filters, '--device', device.id], { cwd: project, logFile, worktree });
  ui.line(stepLine(status === 0, `${label} build`, paint, { ms: Date.now() - since, detail: logFile }));
  if (status !== 0) throw new CompareError(`building ${label} failed (exit ${status}); last lines of ${logFile}:\n${tail(logFile)}`);
  return captureInstalled(device, appId, out, since);
}

export async function runCompare(args: CompareArgs, root: string): Promise<{ summary: CompareSummary; text: string[] }> {
  const paint = painter(colorFor(process.stderr, Boolean(args.json)));
  ui = progress(process.stderr, paint, true);
  const repo = repoRootOf(root);
  const config = await loadPerfConfig(root);
  const plan = resolveAlternations(args.alternations, config?.compare?.alternations);
  const waitFor = config?.compare?.waitFor;
  const threshold = args.threshold ?? config?.compare?.threshold ?? DEFAULT_THRESHOLD_PCT;
  const head = headInfo(repo);
  const base = (() => {
    try {
      return resolveBase(repo, args.base ?? config?.compare?.base);
    } catch (e) {
      throw new CompareError((e as Error).message);
    }
  })();
  if (base.sha === head.sha && !head.dirty) throw new CompareError(`base ${base.ref} is the checked-out commit and the working tree is clean: nothing to compare. Pass --base <older ref>, or make a change.`);

  const platforms = detectPlatforms(root);
  const platform = args.platform ?? (platforms.length === 1 ? platforms[0] : undefined);
  if (!platform) throw new CompareError(`this project has ${platforms.join(' and ')} targets: name one (perfkit-cli compare ios|android)`);
  const appId = configuredBundleId(root, platform);
  const configName = e2eConfigName(root);
  if (!appId || !configName) throw new CompareError(`no ${platform} target with app.bundleId in e2e.config.ts`);
  const configText = readFileSync(join(root, configName), 'utf8');
  const target = targetsOf(configText, platform)[0];
  if (!target) throw new CompareError(`e2e.config.ts has no ${platform} target`);

  // contracts: fail on a bad filter before any build, and run exactly these files in every launch
  const allContracts = await loadAllContracts(root);
  const contracts = filterContracts(allContracts, args.filters);
  const grep = titleGrepArgs(allContracts, contracts);
  delete process.env.PERF_COLLECT_ONLY;
  const files = [...new Set(contracts.flatMap((t) => (t.file ? [t.file] : [])))];
  if (!files.length) throw new CompareError('no perf contracts selected (performance/*.perf.ts)');

  for (const n of runsNotes(contracts, plan.mode === 'fixed' ? plan.n : plan)) say(stepLine('warn', n, paint));

  const { device, value: deviceValue } = await resolveDevice(root, platform, args.device);
  const stamp = new Date().toISOString().slice(0, 19).replace(/:/g, '-');
  const out = join(reportDir(root), 'compare', stamp);
  mkdirSync(out, { recursive: true });
  writeFileSync(join(reportDir(root), '.gitignore'), '*\n');
  const sides = { base: [] as { reports: PerfReport[] }[], head: [] as { reports: PerfReport[] }[] };
  const samples: Record<Side, SideSamples> = { base: [], head: [] };
  const perLaunch: LaunchSamples[] = [];
  const launchReports: NonNullable<CompareSummary['launches']> = [];

  // 1. base worktree with the head's contracts
  const wt = worktreeDir(repo, base.sha);
  const cacheRoot = dirname(wt);
  for (const l of renderHeader({ base: { ref: base.ref, sha: base.sha }, head: { ref: head.ref, sha: head.sha, dirty: head.dirty }, platform, device: device.name, alternations: maxLaunches(plan), auto: plan.mode === 'auto' ? plan : undefined }, paint)) say(l);
  ensureWorktree(repo, base.sha, wt);
  const baseProject = projectInWorktree(repo, root, wt);
  const pkg = (() => {
    try {
      return JSON.parse(readFileSync(join(baseProject, 'package.json'), 'utf8')) as Record<string, Record<string, string> | undefined>;
    } catch {
      return undefined;
    }
  })();
  if (!pkg || !(pkg.dependencies?.['perfkit-cli'] || pkg.devDependencies?.['perfkit-cli'])) {
    throw new CompareError(`the base (${base.ref}) has no perfkit-cli setup in ${baseProject.slice(wt.length + 1) || '.'}/package.json: compare measures the app code of both commits with the head's contracts, but the base app needs the perfkit wiring (perfkit-cli init) to run them. Use a --base that has it.`);
  }
  copyContracts(root, baseProject);
  // the app's own untracked env file (API keys the app reads at startup) is part of what makes the head build run; the base needs the same
  if (existsSync(join(root, '.env'))) copyFileSync(join(root, '.env'), join(baseProject, '.env'));
  const toolDist = resolve(dirname(new URL(import.meta.url).pathname), '..', 'dist');
  say(stepLine(true, `base dependencies: ${prepareDeps(repo, wt, toolDist)}`, paint));

  // 2. head build, captured
  const headArt = await buildAndCapture('head', root, undefined, platform, device, appId, args.filters, join(cacheRoot, 'artifacts', `head-${platform}`), join(out, 'build-head.log'));

  // 3. base build, cached per commit + contracts + platform
  const key = `${base.sha.slice(0, 9)}-${contractsFingerprint(root)}-${platform}`;
  const baseDir = artifactDir(cacheRoot, key);
  const cached: Artifact = { platform, paths: existsSync(baseDir) ? readdirSync(baseDir).map((f) => join(baseDir, f)) : [] };
  let baseArt: Artifact;
  if (!args.rebuild && artifactExists(cached)) {
    say(stepLine('skip', 'base build cached', paint, { detail: 'same commit and contracts; --rebuild to redo it' }));
    baseArt = cached;
  } else baseArt = await buildAndCapture('base', baseProject, { head: repo, base: wt }, platform, device, appId, args.filters, baseDir, join(out, 'build-base.log'));

  // 4. the launches
  const expected = contracts.map((t) => t.title);
  const failedLaunches: NonNullable<CompareSummary['failedLaunches']> = [];
  let runConfig: string | undefined;
  let auto: AutoStep | undefined;
  const runArgs = ['run', ...files, '--target', target, '--runs', '1', ...grep];
  try {
    if (args.device) {
      const text = overrideDevice(configText, platform, deviceValue);
      if (text === undefined) throw new CompareError(`e2e.config.ts has no mobile({ platform: '${platform}' }) target to point at '${args.device}'`);
      runConfig = join(root, 'e2e.perf-device-compare.config.ts');
      writeFileSync(runConfig, text);
      runArgs.push('--config', runConfig);
    }
    const autoState = newAutoState();
    const total = plan.mode === 'fixed' ? plan.n * 2 : null;
    for (let pair = 1; pair <= maxLaunches(plan); pair++) {
      for (const [k, side] of (['base', 'head'] as const).entries()) {
        const i = (pair - 1) * 2 + k + 1;
        const n = pair;
        installArtifact(device, appId, side === 'base' ? baseArt : headArt);
        let t0 = Date.now();
        const finish = (ok: boolean, detail?: string) => ui.line(launchLine(i, total, side, n, paint, { ok, ms: Date.now() - t0, detail }));
        const logOf = (name: string) => join(out, `${name}.log`);
        const { name, reports, failed } = await launchWithRetry(`${side}-${n}`, expected, {
          run: async (name) => {
            t0 = Date.now();
            ui.running(launchLine(i, total, side, n, paint));
            const dir = join(out, name);
            const status = await runCli(runArgs, { cwd: root, env: { PERFKIT_REPORT_DIR: dir, ...(args.device ? { [DEVICE_OVERRIDE_ENV]: `${platform}:${device.name}` } : {}) }, logFile: logOf(name) });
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
    if (runConfig) rmSync(runConfig, { force: true });
    // leave the device with the head build, as `perfkit-cli build` left it
    try {
      installArtifact(device, appId, headArt);
    } catch {}
    if (args.cleanup) {
      removeWorktree(repo, wt);
      rmSync(baseDir, { recursive: true, force: true });
    }
  }

  // 5. verdict
  let measures: MeasureVerdict[];
  let notes: string[];
  if (auto?.measures) ({ measures, notes } = { measures: auto.measures, notes: auto.notes ?? [] });
  else ({ measures, notes } = compareSides(samples.base, samples.head, { threshold }));
  attachLaunches(measures, perLaunch);
  const { verdict, counts } = summarize(measures);
  const warnings = [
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
    base: { ref: base.ref, sha: base.sha },
    head: { ref: head.ref, sha: head.sha, dirty: head.dirty },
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
