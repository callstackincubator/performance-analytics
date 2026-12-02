/**
 * `perfkit-cli compare` orchestration: build head and base once each, then alternate them on one device and run the contracts per launch.
 *
 * Design (see README "Comparing against a base"):
 * - head = the working tree as it is; base = a git worktree of the base commit with the HEAD's contracts, fixtures and configs copied in,
 *   so both builds bundle the same mocks and run the same contracts and only the app code differs.
 * - both builds are captured after `perfkit-cli build` and re-installed in place before each launch (compare-device.ts): seconds, not a rebuild.
 * - each launch is a normal `perfkit-cli run --runs 1` child process (fresh app launch, warmup + measured iterations, environment and device
 *   state handling as always) that writes its reports into its own directory; the verdict reads those reports.
 */
import { spawn } from 'node:child_process';
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { realpathSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import type { CompareArgs } from './args.ts';
import { loadPerfConfig } from './build.ts';
import {
  addLaunch, compareSides, conditionWarnings, DEFAULT_ALTERNATIONS, DEFAULT_THRESHOLD_PCT, CONFIDENCE, MIN_ABS_DELTA, runsNotes, summarize,
  type CompareSummary, type SideSamples,
} from './compare.ts';
import { colorFor, launchLine, painter, progress, renderHeader, renderResult, stepLine } from './compare-ui.ts';
import { artifactDir, artifactExists, captureInstalled, installArtifact, type Artifact, type CompareDevice } from './compare-device.ts';
import { contractsFingerprint, copyContracts, ensureWorktree, headInfo, prepareDeps, projectInWorktree, removeWorktree, repoRootOf, resolveBase, worktreeDir } from './compare-git.ts';
import { listDevices } from './device.ts';
import { findDevice, overrideDevice, targetsOf } from './device-switch.ts';
import { configuredBundleId, DEVICE_OVERRIDE_ENV, e2eConfigName, readConfiguredDevices } from './e2e-config.ts';
import { detectPlatforms } from './init.ts';
import { filterContracts, loadAllContracts } from './manifest.ts';
import { reportDir, type PerfReport } from './report.ts';

/** Progress output (stderr). Set per run by `runCompare`: colour follows the stream and `--json`. */
let ui = progress(process.stderr, painter(false), false);
const say = (m: string) => ui.line(m);

/** A failure that exits 2 (could not compare), as opposed to a verdict. */
export class CompareError extends Error {}

type Side = 'base' | 'head';

/** The launch order: base, head, base, head, ... (ABAB). */
export const schedule = (alternations: number): Side[] => Array.from({ length: alternations * 2 }, (_, i) => (i % 2 === 0 ? 'base' : 'head'));

/**
 * The CLI to spawn: this one, or its copy inside the base worktree for base steps. The base's contracts import `perfkit-cli` from the base's
 * own node_modules, so the process that loads them must be that same copy; two module instances would not share the contract registry.
 */
const cliArgv = (inWorktree?: { head: string; base: string }): string[] => {
  const self = realpathSync(process.argv[1]);
  const rel = inWorktree ? relative(realpathSync(inWorktree.head), self) : '';
  const path = inWorktree && !rel.startsWith('..') && existsSync(join(inWorktree.base, rel)) ? join(inWorktree.base, rel) : process.argv[1];
  return [process.execPath, ...process.execArgv, path];
};

/** Runs a perfkit-cli subcommand as a child, its output in `logFile`. Resolves with the exit status. */
function runCli(args: string[], opts: { cwd: string; env?: NodeJS.ProcessEnv; logFile: string; worktree?: { head: string; base: string } }): Promise<number> {
  mkdirSync(dirname(opts.logFile), { recursive: true });
  const fd = openSync(opts.logFile, 'w');
  const [cmd, ...pre] = cliArgv(opts.worktree);
  return new Promise((done) => {
    const child = spawn(cmd, [...pre, ...args], { cwd: opts.cwd, env: { ...process.env, ...opts.env }, stdio: ['ignore', fd, fd] });
    child.on('error', () => done(1));
    child.on('exit', (code) => {
      closeSync(fd);
      done(code ?? 1);
    });
  });
}

const tail = (file: string, lines = 25): string => {
  try {
    return readFileSync(file, 'utf8').split('\n').slice(-lines).join('\n');
  } catch {
    return '';
  }
};

function readReports(dir: string): PerfReport[] {
  try {
    return readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')) as PerfReport);
  } catch {
    return [];
  }
}

async function resolveDevice(root: string, platform: 'ios' | 'android', wanted: string | undefined): Promise<{ device: CompareDevice; value: string }> {
  const want = wanted ?? readConfiguredDevices(root)[platform];
  const list = (await listDevices(root, true)).filter((d) => d.platform === platform);
  if (!want) throw new CompareError(`no ${platform} device: pass --device <name|UDID|serial> (or set mobile({ device }) in e2e.config.ts)`);
  const hit = findDevice(list, want);
  if (!hit) throw new CompareError(`no ${platform} device '${want}' (a name, UDID, adb serial or AVD name; exact). Available: ${list.map((d) => d.label).join(', ') || 'none found'}`);
  if (!hit.booted) throw new CompareError(`'${want}' is not running; boot it first (compare installs builds on a running device)`);
  const id = platform === 'android' ? (hit.id ?? hit.value) : hit.id;
  if (!id) throw new CompareError(`could not tell the id of '${want}'; pass its UDID`);
  return { device: { platform, kind: hit.kind, id, name: hit.name ?? hit.value }, value: hit.kind === 'device' ? hit.value : (wanted ?? hit.value) };
}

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
  const alternations = args.alternations ?? config?.compare?.alternations ?? DEFAULT_ALTERNATIONS;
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
  const contracts = filterContracts(await loadAllContracts(root), args.filters);
  delete process.env.PERF_COLLECT_ONLY;
  const files = [...new Set(contracts.flatMap((t) => (t.file ? [`performance/${t.file}`] : [])))];
  if (!files.length) throw new CompareError('no perf contracts selected (performance/*.perf.ts)');

  for (const n of runsNotes(contracts, alternations)) say(stepLine('warn', n, paint));

  const { device, value: deviceValue } = await resolveDevice(root, platform, args.device);
  const stamp = new Date().toISOString().slice(0, 19).replace(/:/g, '-');
  const out = join(reportDir(root), 'compare', stamp);
  mkdirSync(out, { recursive: true });
  writeFileSync(join(reportDir(root), '.gitignore'), '*\n');
  const sides = { base: [] as { reports: PerfReport[] }[], head: [] as { reports: PerfReport[] }[] };

  // 1. base worktree with the head's contracts
  const wt = worktreeDir(repo, base.sha);
  const cacheRoot = dirname(wt);
  for (const l of renderHeader({ base: { ref: base.ref, sha: base.sha }, head: { ref: head.ref, sha: head.sha, dirty: head.dirty }, platform, device: device.name, alternations }, paint)) say(l);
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
  let runConfig: string | undefined;
  const runArgs = ['run', ...files, '--target', target, '--runs', '1'];
  try {
    if (args.device) {
      const text = overrideDevice(configText, platform, deviceValue);
      if (text === undefined) throw new CompareError(`e2e.config.ts has no mobile({ platform: '${platform}' }) target to point at '${args.device}'`);
      runConfig = join(root, 'e2e.perf-device-compare.config.ts');
      writeFileSync(runConfig, text);
      runArgs.push('--config', runConfig);
    }
    const order = schedule(alternations);
    for (const [i, side] of order.entries()) {
      const n = sides[side].length + 1;
      const dir = join(out, `${side}-${n}`);
      installArtifact(device, appId, side === 'base' ? baseArt : headArt);
      ui.running(launchLine(i + 1, order.length, side, n, paint));
      const t0 = Date.now();
      const log = join(out, `${side}-${n}.log`);
      const status = await runCli(runArgs, { cwd: root, env: { PERFKIT_REPORT_DIR: dir, ...(args.device ? { [DEVICE_OVERRIDE_ENV]: `${platform}:${device.name}` } : {}) }, logFile: log });
      const reports = readReports(dir);
      const finish = (ok: boolean, detail?: string) => ui.line(launchLine(i + 1, order.length, side, n, paint, { ok, ms: Date.now() - t0, detail }));
      if (!reports.length) finish(false, `no report (exit ${status})`);
      if (!reports.length) throw new CompareError(`the ${side} launch #${n} produced no report (exit ${status}); last lines of ${log}:\n${tail(log)}`);
      // a launch that measured nothing (the app never reached the screen, wrong device, ...) cannot be compared: say why, do not average it away
      const measured: SideSamples = [];
      addLaunch(measured, reports);
      if (!measured.some((e) => Object.keys(e.metrics).length)) {
        finish(false, 'measured nothing');
        throw new CompareError(`the ${side} launch #${n} measured nothing (exit ${status}): ${reports.map((r) => r.error).find(Boolean) ?? 'no measured iteration passed'}\nlog: ${log}`);
      }
      finish(true, `${measured.reduce((t, e) => t + (Object.values(e.metrics)[0]?.flat().length ?? 0), 0)} iterations measured`);
      sides[side].push({ reports });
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
  const samples: Record<Side, SideSamples> = { base: [], head: [] };
  for (const s of ['base', 'head'] as const) for (const l of sides[s]) addLaunch(samples[s], l.reports);
  const { measures, notes } = compareSides(samples.base, samples.head, { threshold });
  const { verdict, counts } = summarize(measures);
  const warnings = [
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
    alternations,
    warnings,
    measures,
  };
  writeFileSync(join(out, 'compare.json'), JSON.stringify(summary, null, 2) + '\n');
  const n = (s: Side) => samples[s].reduce((t, e) => t + (Object.values(e.metrics)[0]?.flat().length ?? 0), 0);
  const text = renderResult(summary, { base: n('base'), head: n('head') }, join(out, 'compare.json'), painter(colorFor(process.stdout, Boolean(args.json))));
  return { summary, text };
}
