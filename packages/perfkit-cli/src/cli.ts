#!/usr/bin/env node
/**
 * `perfkit-cli mocks [files...] [--grep <title>] [--prune]`: resolve (generate or reuse) the fixtures the performance/*.perf.ts contracts declare,
 * without running a device. Contracts register through perf(), so we import them with perf() in collect-only mode.
 */
import { spawnSync } from 'node:child_process';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseBuildArgs, parseMocksArgs } from './args.ts';
import { adbSerials, androidTargetAbi } from './target.ts';
import { agentDeviceStateDir, projectRoot, useOwnAgentDeviceState } from './project.ts';
import { androidTargetProblem, loadPerfConfig, runBuildCommand, renderBuild, resetMetroCache, resolveBuild, snapshotPodfileLock } from './build.ts';

const [cmd, ...rest] = process.argv.slice(2);
// perfkit-cli runs get their own agent-device daemon/sessions instead of the shared ~/.agent-device
useOwnAgentDeviceState(projectRoot());

const BUILD_USAGE = `usage: perfkit-cli build ios|android [test filters...] [--device <name|UDID|serial|AVD>] [--no-device] [--dry-run] [-- build args...]\n  --no-device          Android: only make the app (arm64, for any phone) and keep it in .perf/build/android; needs no phone or emulator, e.g. on CI\n  --dry-run            print the resolved command and env, run nothing\n  test filters...      only bundle perf tests whose contract file name or title contains a filter (default: all); mocks are generated here (perf.config.ts mocks.autoGenerate) and recorded in .perf/build-manifest.json
  build args...        after "--" (or unknown flags); appended to the build command (always Release: \`expo run:<platform>\` in Expo projects, \`react-native run-<platform>\` in bare ones; perf.config.ts \`build\` overrides)\n  --device <device>    the simulator, emulator or phone to build for and install on (name, UDID, adb serial or AVD name; the emulator must be running). Needed with several Android devices connected`;

const USAGE = `usage: perfkit-cli init [--yes] [--dry-run] [--api-url <url>] [--no-mocking] [--platforms ios,android] [--device <name>] [--entry <file>] [--wiring <path>] [--no-skill]\n                                          # wire a project up (e2e config + device, example contract, app wiring, entry import, Babel, scripts, .gitignore, agent skill); asks each step unless flagged, --yes or no TTY\n       perfkit-cli run --target <name> [--device <device>] [files...] [e2e run flags]   # e2e run on performance/**/*.perf.ts, exactly one target; files you pass replace that default; --device runs on that device (installs the kept build there if needed, no rebuild)
                                          # --runs <n>: repeat each test n times (fresh app launch per run), report p50/p95 across runs; overrides perf.runs(n)
       perfkit-cli mocks [files...] [--grep <title>] [--prune]   # generate/reuse fixtures for performance/*.perf.ts
       perfkit-cli build ios|android [--device <device>] [--dry-run]   # Release build with mocking enabled, installed on that device
       perfkit-cli compare [ios|android] [--base <ref>] [--alternations <n|auto>] [--threshold <pct>] [--device <device>] [--json]   # base vs head on one device, one line per metric, exit 1 on regression (see compare --help)
       perfkit-cli compare show [path] [--format text|md|html]   # re-render the latest (or a given) saved compare.json, no build, no device
       perfkit-cli pack [--base <ref>] [--base-app <path> --head-app <path>] [--smoke] [--out <dir>]   # Android: app.apk + tests.zip, to run the comparison on a phone elsewhere (see pack --help)
       perfkit-cli packed --device <serial> --out <dir>   # in an unpacked test package: run it
       perfkit-cli budget capture [ios|android] [test filters...] [--runs <n>] [--headroom <pct>] [--device <device>] [--replace-reference] [--dry-run]   # measure on one device, write perf.budget + perf.device into the contract (see budget capture --help)\n       perfkit-cli doctor [--platform ios|android] [--device <id|name>] [--json]   # read-only: what perfkit-cli can control; several devices → list, --device for details\n       perfkit-cli env apply|restore --device <serial> [--options <json>]   # internal, Android only\n       perfkit-cli history clear [test filter]   # delete the kept per-test run history\n       perfkit-cli guide   # print the agent skill (SKILL.md) shipped with this version
  files...        only these contracts (e.g. user-list.perf.ts)
  --grep <title>  only contracts whose title contains <title> (case-insensitive)
  --prune         after resolving ALL contracts, delete performance/generated/*.mock.json no contract uses (cannot combine with files/--grep)`;



/**
 * `perfkit-cli build ios|android`: runs the Release build command (worked out for Expo / bare React Native, or perf.config.ts `build`)
 * with the env contract (PERF_MOCKING=1). Only this build
 * contains the interceptor; a normal build has none. See build.ts.
 */
if (cmd === 'init') {
  const clack = await import('@clack/prompts');
  const { applyInit, missingPrerequisites, planInit, renderPlan, renderPrerequisites, renderSummary } = await import('./init.ts');
  const { INIT_USAGE, parseInitArgs } = await import('./args.ts');
  const { clackPrompter, resolveInitOptions } = await import('./prompts.ts');
  const { logoBanner } = await import('./logo.ts');
  if (rest.includes('--help') || rest.includes('-h')) {
    console.log(INIT_USAGE);
    process.exit(0);
  }
  const args = parseInitArgs(rest);
  if (typeof args === 'string') {
    console.error(`perfkit-cli init: ${args}\n${INIT_USAGE}`);
    process.exit(2);
  }
  const root = projectRoot();
  // before any prompt or file: the e2e runner and the perfkit-sdk must already be in the app
  const missing = missingPrerequisites(root);
  const tty = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const interactive = !args.yes && tty;
  process.stdout.write(logoBanner(process.stdout));
  clack.intro(args.dryRun ? 'perfkit-cli init --dry-run' : 'perfkit-cli init');
  if (missing.length) {
    const color = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;
    clack.note(renderPrerequisites(missing, color), `Missing ${missing.length} prerequisite${missing.length === 1 ? '' : 's'}`);
    clack.cancel(`Nothing was written. Fix ${missing.length === 1 ? 'it' : 'them'}, then re-run perfkit-cli init.`);
    process.exit(1);
  }
  const options = await resolveInitOptions(args, root, interactive, interactive ? clackPrompter() : undefined);
  if (options === null) {
    clack.cancel('Cancelled; no changes were made');
    process.exit(130);
  }
  if (typeof options === 'string') {
    clack.log.error(options);
    process.exit(2);
  }
  const plan = planInit(root, options);
  if (!args.dryRun) {
    const spinner = clack.spinner();
    spinner.start('Setting up the project');
    try {
      applyInit(root, plan);
    } catch (e) {
      spinner.error('Setup failed');
      clack.log.error((e as Error).message);
      process.exit(1);
    }
    spinner.stop('Project set up');
  }
  if (args.dryRun) clack.log.message(renderPlan(plan, true));
  else {
    clack.note(renderSummary(plan), 'What changed');
    for (const n of plan.notes) clack.log.warn(n);
  }
  clack.outro(args.dryRun ? 'Dry run: nothing written' : 'perfkit-cli is set up. Next: npm run perf:mocks, npm run perf:build, npm run perf:ios');
  process.exit(0);
}
if (cmd === 'env') {
  // `env plan` prints what perf.environment() will do (public); `env apply|restore` drive the Android lifecycle by hand (internal).
  const { ENV_USAGE, parseEnvArgs } = await import('./args.ts');
  const { applyEnvironment, armSignals, restoreFromFile, SNAPSHOT_NAME } = await import('./env-run.ts');
  const args = parseEnvArgs(rest);
  if (typeof args === 'string') {
    console.error(`perfkit-cli env: ${args}\n${ENV_USAGE}`);
    process.exit(2);
  }
  if (args.action === 'plan') {
    const { envPlanFromFile } = await import('./env-plan.ts');
    try {
      // the connected devices of this platform and kind: is each the reference device?
      const { discoverDevices } = await import('./doctor-probe.ts');
      const { runDeviceFromDiscovered } = await import('./reference-device.ts');
      const current = (await discoverDevices().catch(() => [])).map(runDeviceFromDiscovered).filter((d) => d.platform === args.platform && d.kind === args.target);
      // titles must be unique across every contract in performance/, not only in this file
      await (await import('./manifest.ts')).loadAllContracts(projectRoot());
      delete process.env.PERF_COLLECT_ONLY;
      console.log(await envPlanFromFile(resolve(args.file), args.platform, args.target, current));
    } catch (e) {
      console.error(`perfkit-cli env plan: ${(e as Error).message}`);
      process.exit(1);
    }
    process.exit(0);
  }
  const outDir = resolve(args.out ?? join('.perfkit', 'env', args.device));
  const file = join(outDir, SNAPSHOT_NAME);
  try {
    if (args.action === 'apply') {
      const wanted = args.options ? JSON.parse(args.options) : {};
      const disarm = armSignals(file);
      const { results } = await applyEnvironment({ serial: args.device, wanted, outDir });
      disarm();
      console.log(JSON.stringify({ snapshot: file, results }, null, 2));
      process.exit(results.some((r) => r.status === 'failed') ? 1 : 0);
    } else {
      const results = await restoreFromFile(file);
      console.log(JSON.stringify({ snapshot: file, results }, null, 2));
      process.exit(results.some((r) => r.status === 'failed') ? 1 : 0);
    }
  } catch (e) {
    console.error(`perfkit-cli env: ${(e as Error).message}`);
    process.exit(1);
  }
}

if (cmd === 'doctor') {
  const { DOCTOR_USAGE, parseDoctorArgs } = await import('./args.ts');
  const { discoverDevices, doctorDevice } = await import('./doctor-probe.ts');
  const { renderReport } = await import('./doctor.ts');
  const args = parseDoctorArgs(rest);
  if (typeof args === 'string') {
    console.error(`perfkit-cli doctor: ${args}\n${DOCTOR_USAGE}`);
    process.exit(2);
  }
  const all = await discoverDevices();
  const byPlatform = args.platform ? all.filter((d) => (args.platform === 'android' ? d.kind === 'android' : d.kind !== 'android')) : all;
  const picked = args.device ? byPlatform.filter((d) => d.id === args.device || d.name.toLowerCase() === args.device!.toLowerCase()) : byPlatform;
  if (!picked.length) {
    console.error(args.device ? `perfkit-cli doctor: no connected device '${args.device}' (have: ${byPlatform.map((d) => d.id).join(', ') || 'none'})` : `perfkit-cli doctor: no connected ${args.platform ?? ''} device found (adb, devicectl, booted simulators)`.replace('  ', ' '));
    process.exit(1);
  }
  // several devices and none chosen: list them, details only for the one named with --device
  if (picked.length > 1 && !args.device && !args.json) {
    console.log(`${picked.length} devices connected:\n${picked.map((d) => `  ${d.name}  (${d.kind}, ${d.id})`).join('\n')}\nPass --device <id|name> for one device's details.`);
    process.exit(0);
  }
  const reports = await Promise.all(picked.map((d) => doctorDevice(d)));
  // the lab-mode checks: SDK, build flag, sink (the project is the cwd's project root)
  const { labChecks, androidLabChecks, renderLabChecks } = await import('./doctor-lab.ts');
  const root = projectRoot();
  const labs = await Promise.all(reports.map((r) => (r.kind === 'android' ? androidLabChecks(root, r.id) : labChecks(root, r.kind))));
  // contracts that mock an origin the app's mocking file leaves empty (best effort: contracts that fail to load are skipped)
  try {
    const { loadAllContracts } = await import('./manifest.ts');
    const { originProblems } = await import('./mocking-origins.ts');
    const contracts = await loadAllContracts(root);
    const problems = originProblems(root, contracts);
    delete process.env.PERF_COLLECT_ONLY;
    // the reference device(s) the contracts declare (perf.device) and whether each device here is one
    const { distinctReferences, referenceStatusLines, runDeviceFromDoctor } = await import('./reference-device.ts');
    for (const r of reports) {
      const dev = runDeviceFromDoctor(r);
      r.reference = referenceStatusLines(distinctReferences(contracts, dev.platform), [dev]);
    }
    const check = { label: 'mock origins', ok: !problems.length, detail: problems.length ? problems.join(' ') : 'every origin the contracts mock is set in the mocking file' };
    labs.forEach((l) => l?.push(check));
  } catch (e) {
    // other load failures are skipped (best effort), but duplicate titles break every run: say so
    const { DuplicateTitlesError } = await import('./duplicate-titles.ts');
    if (e instanceof DuplicateTitlesError) labs.forEach((l) => l?.push({ label: 'unique test titles', ok: false, detail: e.message.replace(/\n/g, ' ') }));
  }
  reports.forEach((r, i) => labs[i] && (r.lab = labs[i]));
  console.log(args.json ? JSON.stringify({ devices: reports }, null, 2) : reports.map((r) => renderReport(r) + (r.lab ? renderLabChecks(r.lab) : '')).join('\n\n'));
  process.exit(0);
}
if (cmd === 'compare') {
  // base vs head on one device with a regression verdict (compare-run.ts): exit 0 = ok, 1 = regression, 2 = could not compare
  const { COMPARE_USAGE, parseCompareArgs } = await import('./args.ts');
  if (rest[0] === 'show') {
    // re-render a saved compare.json (compare-show.ts): no build, no device; the exit code is the saved verdict's
    const { SHOW_USAGE, findCompareJson, parseShowArgs, readSummary, renderSaved, writeHtmlReport } = await import('./compare-show.ts');
    if (rest.includes('--help') || rest.includes('-h')) {
      console.log(SHOW_USAGE);
      process.exit(0);
    }
    const show = parseShowArgs(rest.slice(1));
    if (typeof show === 'string') {
      console.error(`perfkit-cli compare show: ${show}\n${SHOW_USAGE}`);
      process.exit(2);
    }
    try {
      const file = findCompareJson(projectRoot(), show.path);
      const summary = readSummary(file);
      const { colorFor } = await import('./compare-ui.ts');
      console.log(show.format === 'html' ? writeHtmlReport(summary, file) : renderSaved(summary, file, show.format, colorFor(process.stdout, false)));
      process.exit(summary.verdict === 'regression' ? 1 : 0);
    } catch (e) {
      console.error(`perfkit-cli compare show: ${(e as Error).message}`);
      process.exit(2);
    }
  }
  if (rest.includes('--help') || rest.includes('-h')) {
    console.log(COMPARE_USAGE);
    process.exit(0);
  }
  const args = parseCompareArgs(rest);
  if (typeof args === 'string') {
    console.error(`perfkit-cli compare: ${args}\n${COMPARE_USAGE}`);
    process.exit(2);
  }
  const { runCompare } = await import('./compare-run.ts');
  try {
    const { summary, text } = await runCompare(args, projectRoot());
    console.log(args.json ? JSON.stringify(summary, null, 2) : text.join('\n'));
    process.exit(summary.verdict === 'regression' ? 1 : 0);
  } catch (e) {
    console.error(`perfkit-cli compare: ${(e as Error).message}`);
    process.exit(2);
  }
}
if (cmd === 'pack') {
  // everything another machine needs to run the perf tests on a phone (pack.ts)
  const { PACK_USAGE, parsePackArgs } = await import('./args.ts');
  if (rest.includes('--help') || rest.includes('-h')) {
    console.log(PACK_USAGE);
    process.exit(0);
  }
  const args = parsePackArgs(rest);
  if (typeof args === 'string') {
    console.error(`perfkit-cli pack: ${args}\n${PACK_USAGE}`);
    process.exit(2);
  }
  const { runPack } = await import('./pack.ts');
  try {
    const { out } = await runPack(args, projectRoot());
    console.log(out);
    process.exit(0);
  } catch (e) {
    console.error(`perfkit-cli pack: ${(e as Error).message}`);
    process.exit(1);
  }
}
if (cmd === 'packed') {
  // the other end of `pack`: run the package this is in (pack-run.ts), with compare's exit codes
  const { PACKED_USAGE, parsePackedArgs } = await import('./args.ts');
  if (rest.includes('--help') || rest.includes('-h')) {
    console.log(PACKED_USAGE);
    process.exit(0);
  }
  const args = parsePackedArgs(rest);
  if (typeof args === 'string') {
    console.error(`perfkit-cli packed: ${args}\n${PACKED_USAGE}`);
    process.exit(2);
  }
  const { exitCodeOf, runPacked } = await import('./pack-run.ts');
  try {
    const result = await runPacked(args, projectRoot());
    if (result.error) console.error(`perfkit-cli packed: ${result.error}`);
    process.exit(exitCodeOf(result));
  } catch (e) {
    console.error(`perfkit-cli packed: ${(e as Error).message}`);
    process.exit(2);
  }
}
if (cmd === 'budget') {
  // `budget capture`: measure on one device and write perf.budget + perf.device into the contract (budget-capture-run.ts)
  const { BUDGET_USAGE, parseBudgetCaptureArgs } = await import('./args.ts');
  if (rest[0] !== 'capture' || rest.includes('--help') || rest.includes('-h')) {
    console.log(BUDGET_USAGE);
    process.exit(rest[0] === 'capture' || rest.includes('--help') || rest.includes('-h') ? 0 : 2);
  }
  const args = parseBudgetCaptureArgs(rest.slice(1));
  if (typeof args === 'string') {
    console.error(`perfkit-cli budget capture: ${args}\n${BUDGET_USAGE}`);
    process.exit(2);
  }
  const { runBudgetCapture } = await import('./budget-capture-run.ts');
  try {
    const { lines, exitCode } = await runBudgetCapture(args, projectRoot());
    console.log(lines.join('\n'));
    process.exit(exitCode);
  } catch (e) {
    console.error(`perfkit-cli budget capture: ${(e as Error).message}`);
    process.exit(1);
  }
}
if (cmd === 'history') {
  if (rest[0] !== 'clear') {
    console.error('usage: perfkit-cli history clear [test filter]   # delete the kept run history (performance/reports/history); newest runs of each test+target are kept up to PERFKIT_HISTORY_KEEP (default 10)');
    process.exit(2);
  }
  const { clearHistory } = await import('./history.ts');
  const { REPORT_DIR } = await import('./report.ts');
  const removed = clearHistory(join(projectRoot(), REPORT_DIR), rest[1]);
  console.log(removed.length ? `cleared history of ${removed.length} test/target pair${removed.length === 1 ? '' : 's'}:\n${removed.map((k) => `  ${k}`).join('\n')}` : 'no history to clear');
  process.exit(0);
}

if (cmd === 'guide') {
  const { readFileSync } = await import('node:fs');
  const { SKILL_DIR } = await import('./init.ts');
  process.stdout.write(readFileSync(join(SKILL_DIR, 'SKILL.md'), 'utf8'));
  process.exit(0);
}
if (cmd === 'run') {
  const { e2eFilesGiven } = await import('./args.ts');
  const { TESTS_GLOB } = await import('./init.ts');
  // Files you pass replace the default; with none, the contracts glob. Everything else goes to `e2e run` untouched.
  // `npm run perf --target ios` (no `--`) makes npm eat the flag: it arrives as a bare `ios` plus npm_config_target. Restore the flag.
  // Depending on the npm version, npm_config_target is "ios" or just "true" (the value then arrives as the first bare word).
  const npmTarget = process.env.npm_config_target;
  let args = rest;
  if (npmTarget && !rest.some((a) => a === '--target' || a.startsWith('--target='))) {
    const i = npmTarget === 'true' ? rest.findIndex((a) => !a.startsWith('-')) : rest.indexOf(npmTarget);
    if (i >= 0) args = [...rest.slice(0, i), ...rest.slice(i + 1), '--target', npmTarget === 'true' ? rest[i] : npmTarget];
  }
  // `--device <x>` is perfkit-cli's own: the run's device, over the e2e config's (lifted out so e2e never takes its value for a file)
  let deviceFlag: string | undefined;
  {
    const { takeDeviceFlag } = await import('./args.ts');
    const taken = takeDeviceFlag(args);
    if (typeof taken === 'string') {
      console.error(`perfkit-cli run: ${taken}`);
      process.exit(2);
    }
    deviceFlag = taken.device;
    args = taken.args;
  }
  // `--runs n` is perfkit-cli's own (not an e2e flag): repeat every selected test n times, overriding perf.runs()
  // e2e forks its test worker with stdin ignored, so only this process can tell whether a person is at the terminal (first-run device prompts wait for them)
  const { INTERACTIVE_ENV, interactiveForRun } = await import('./core/metrics/lab/first-run.ts');
  const runEnv: Record<string, string> = {
    PERFKIT_RUN_STAMP: new Date().toISOString().slice(0, 19).replace(/:/g, '-'),
    [INTERACTIVE_ENV]: interactiveForRun({ stdin: process.stdin.isTTY, stdout: process.stdout.isTTY }),
  };
  {
    const i = args.findIndex((a) => a === '--runs' || a.startsWith('--runs='));
    if (i >= 0) {
      const raw = args[i].includes('=') ? args[i].slice('--runs='.length) : args[i + 1];
      if (!/^[1-9]\d*$/.test(raw ?? '')) {
        console.error(`perfkit-cli run: --runs needs an integer >= 1 (got '${raw ?? ''}')`);
        process.exit(2);
      }
      runEnv.PERFKIT_RUNS = raw;
      args = args.filter((_, j) => j !== i && !(j === i + 1 && !args[i].includes('=')));
    }
  }
  const files = e2eFilesGiven(args) ? [] : [TESTS_GLOB];
  const root = projectRoot();
  // exactly one target, checked before any device work
  {
    const { targetProblem } = await import('./args.ts');
    const { e2eConfigName, targetNames } = await import('./e2e-config.ts');
    const { readFileSync } = await import('node:fs');
    const ci = args.findIndex((a) => a === '--config' || a.startsWith('--config='));
    const given = ci < 0 ? undefined : args[ci].includes('=') ? args[ci].slice(9) : args[ci + 1];
    const cfgName = given ?? e2eConfigName(root);
    let text = '';
    try {
      text = cfgName ? readFileSync(resolve(root, cfgName), 'utf8') : '';
    } catch {}
    const problem = targetProblem(args, targetNames(text));
    if (problem) {
      console.error(problem);
      process.exit(2);
    }
  }
  // workers: `--workers` > perf.config.ts `workers` (passed on to e2e) > e2e.config.ts. Repeated runs need exactly one.
  {
    const { loadPerfConfig } = await import('./build.ts');
    const { configuredWorkers } = await import('./e2e-config.ts');
    const wi = args.findIndex((a) => a === '--workers' || a.startsWith('--workers='));
    const cliWorkers = wi < 0 ? undefined : Number(args[wi].includes('=') ? args[wi].slice('--workers='.length) : args[wi + 1]);
    const fromPerf = (await loadPerfConfig(root))?.workers;
    if (wi < 0 && fromPerf !== undefined) args = [...args, '--workers', String(fromPerf)];
    const workers = cliWorkers ?? fromPerf ?? configuredWorkers(root);
    if (workers !== undefined && Number.isFinite(workers)) runEnv.PERFKIT_WORKERS = String(workers);
    if (runEnv.PERFKIT_RUNS && Number(runEnv.PERFKIT_RUNS) > 1 && workers !== undefined && workers > 1) {
      console.error(`perfkit-cli run: --runs ${runEnv.PERFKIT_RUNS} needs workers: 1 (runs of a test are sequential and share one device), got ${workers}`);
      process.exit(2);
    }
  }
  let selectedForRun: import('./manifest.ts').ContractTest[] = [];
  // Before any device work: every test this run selects must be in the app's mock bundle (a filtered build bundles only some).
  {
    const { selectionArgs } = await import('./args.ts');
    const { loadAllContracts, mocksProblem, readManifest, selectedTests, unbundledProblem } = await import('./manifest.ts');
    await (await import('./startup-contract.ts')).contractFiles(root); // before e2e looks for files: the built-in test must be there, or gone
    const listed = spawnSync('npx', ['--no-install', 'e2e', 'list', ...files, ...selectionArgs(args)], { cwd: root, encoding: 'utf8' });
    if (listed.status === 0) {
      const all = await loadAllContracts(root);
      delete process.env.PERF_COLLECT_ONLY; // loadAllContracts sets it; the e2e child must register tests for real
      const selected = selectedTests(listed.stdout, all);
      selectedForRun = selected;
      const manifest = readManifest(root);
      // with --device the check is made against the kept build of that device's platform (below)
      const problem = deviceFlag ? undefined : (unbundledProblem(selected.map((t) => t.title), manifest) ?? mocksProblem(root, selected, manifest));
      if (problem) {
        console.error(problem);
        process.exit(2);
      }
    } else {
      console.warn('perfkit-cli run: could not list the selected tests, skipping the mock bundle check');
    }
  }
  const argv = ['--no-install', 'e2e', 'run', ...files, ...args];
  // A real iPhone needs agent-device's UI runner signed with the user's team (see runner-signing.ts).
  const { planRunnerSigning, probeRunnerSigning, runIncludesIos } = await import('./runner-signing.ts');
  const { readConfiguredDevices } = await import('./e2e-config.ts');
  // the device the run uses (a phone there needs the runner signed): --device, else the config's iOS device
  const candidates = deviceFlag
    ? [deviceFlag]
    : (runIncludesIos(args) ? [readConfiguredDevices(root).ios] : []).filter((d): d is string => !!d);
  let iosDevice: string | undefined = candidates[0];
  let signing = planRunnerSigning(probeRunnerSigning(root, iosDevice));
  for (const c of candidates.slice(1)) {
    if (Object.keys(signing.env).length || signing.problem) break;
    iosDevice = c;
    signing = planRunnerSigning(probeRunnerSigning(root, c));
  }
  // A daemon left over from an earlier run with other signing keeps it for every run. When it is this project's own daemon (perfkit-cli
  // gives each project its own state dir), restart it; one the user runs elsewhere (their own state dir) is only reported.
  if (signing.staleDaemon && (process.env.AGENT_DEVICE_STATE_DIR ?? agentDeviceStateDir(root)) === agentDeviceStateDir(root)) {
    const { stopAgentDevice } = await import('./project.ts');
    console.log('perfkit-cli run: restarting the stale agent-device daemon (it was started with other runner signing).');
    stopAgentDevice(agentDeviceStateDir(root));
    signing = planRunnerSigning(probeRunnerSigning(root, iosDevice));
  }
  if (signing.notes.length) (await import('@clack/prompts')).note(signing.notes.join('\n'), 'iOS runner signing');
  // Every agent-device call from here on (device listing below starts the daemon, which keeps the env it started with) must see the signing,
  // not only the final e2e spawn: otherwise the runner is built with agent-device's default team.
  Object.assign(process.env, signing.env);
  if (signing.problem) {
    console.error(signing.problem);
    process.exit(1);
  }
  // --device: the build must be on that device; install the kept copy when it is missing or not this build (kept-build.ts)
  let flagDevice: import('./device.ts').ListedDevice | undefined;
  if (deviceFlag) {
    const { findDevice, targetsInArgs, targetsOf } = await import('./device-switch.ts');
    const { listDevices } = await import('./device.ts');
    const { e2eConfigName } = await import('./e2e-config.ts');
    const { readFileSync } = await import('node:fs');
    const { appInstalled } = await import('./app-installed.ts');
    const { contractsProblem, prepareRunDevice } = await import('./kept-build.ts');
    const { readManifest } = await import('./manifest.ts');
    const list = await listDevices(root, true);
    flagDevice = findDevice(list, deviceFlag);
    if (!flagDevice) {
      console.error(`perfkit-cli run: no device '${deviceFlag}' (a name, UDID, adb serial or AVD name; exact). Available: ${list.map((d) => d.label).join(', ') || 'none found'}`);
      process.exit(2);
    }
    const cfgName = e2eConfigName(root);
    const configText = cfgName ? readFileSync(join(root, cfgName), 'utf8') : '';
    const target = targetsInArgs(args)[0];
    const targetPlatform = (['ios', 'android'] as const).find((p) => target && targetsOf(configText, p).includes(target));
    if (targetPlatform && targetPlatform !== flagDevice.platform) {
      console.error(`perfkit-cli run: --target ${target} drives ${targetPlatform}, but '${deviceFlag}' is ${flagDevice.platform === 'ios' ? 'an iOS' : 'an Android'} device. Pick a ${targetPlatform} device, or the ${flagDevice.platform} target.`);
      process.exit(2);
    }
    const platform = flagDevice.platform;
    const id = platform === 'android' ? (flagDevice.booted ? (flagDevice.id ?? flagDevice.value) : undefined) : flagDevice.id;
    if (platform === 'android' && !flagDevice.booted) {
      console.error(`perfkit-cli run: '${deviceFlag}' is an emulator that is not running; --device checks and installs the build on a running one. Start it (emulator -avd ${flagDevice.value}), then run again.`);
      process.exit(2);
    }
    if (!id) {
      console.error(`perfkit-cli run: could not tell the id of '${deviceFlag}'; pass its UDID (xcrun simctl list devices, xcrun devicectl list devices).`);
      process.exit(2);
    }
    if (platform === 'ios' && flagDevice.kind === 'simulator' && !flagDevice.booted) {
      console.log(`perfkit-cli run: booting simulator ${flagDevice.name ?? flagDevice.value}…`);
      spawnSync('xcrun', ['simctl', 'boot', id], { stdio: 'ignore' });
    }
    const device = { platform, kind: flagDevice.kind, id, name: flagDevice.name ?? flagDevice.value };
    const record = readManifest(root)?.builds?.[platform];
    const perfConfig = await loadPerfConfig(root).catch(() => undefined);
    const message = prepareRunDevice(
      { device, listed: flagDevice, record, contractsProblem: record ? contractsProblem(root, selectedForRun, record) : undefined, customBuild: perfConfig?.build?.[platform] !== undefined },
      { root, appInstalled: (d, appId) => appInstalled(flagDevice!, appId), log: (m) => console.log(m) },
    );
    if (message) {
      console.error(message);
      process.exit(2);
    }
  } else {
    const { appInstalled, devicesInRun, missingAppMessage } = await import('./app-installed.ts');
    const { findDevice, targetsInArgs, targetsOf } = await import('./device-switch.ts');
    const { listDevices } = await import('./device.ts');
    const { configuredBundleId, e2eConfigName } = await import('./e2e-config.ts');
    const { readFileSync } = await import('node:fs');
    const configName = e2eConfigName(root);
    const configText = configName ? readFileSync(join(root, configName), 'utf8') : '';
    const wanted = targetsInArgs(args);
    const configured = Object.fromEntries(
      Object.entries(readConfiguredDevices(root)).filter(([plat]) => !wanted.length || targetsOf(configText, plat as 'ios' | 'android').some((t) => wanted.includes(t))),
    ) as Partial<Record<'ios' | 'android', string>>;
    const used = devicesInRun(await listDevices(root, true), [{}], configured, findDevice);
    const missing = used.flatMap((device) => {
      const appId = configuredBundleId(root, device.platform);
      return appId && appInstalled(device, appId) === false ? [{ device, appId }] : [];
    });
    if (missing.length) {
      const perfConfig = await loadPerfConfig(root).catch(() => undefined);
      console.error(missingAppMessage(missing, { customBuild: (p) => perfConfig?.build?.[p] !== undefined }));
      process.exit(2);
    }
  }
  const startedAt = Date.now();
  const runEnvFull: NodeJS.ProcessEnv = { ...process.env, ...runEnv, ...signing.env };
  // --device: the rest of the run (device prep, bundle id lookups) sees it as the platform's configured device, as `compare --device` does
  if (flagDevice) runEnvFull[(await import('./e2e-config.ts')).DEVICE_OVERRIDE_ENV] = `${flagDevice.platform}:${flagDevice.kind === 'device' ? flagDevice.value : deviceFlag}`;
  // e2e's engine finds a phone by name only: a UDID in the config's device env var (e.g. PERFKIT_IOS_DEVICE=<UDID>) is passed on as the phone's name
  {
    const { deviceEnvVars, e2eConfigName: cfgName } = await import('./e2e-config.ts');
    const { listDevices } = await import('./device.ts');
    const { findDevice } = await import('./device-switch.ts');
    const { readFileSync } = await import('node:fs');
    const cfg = cfgName(root);
    const vars = cfg ? deviceEnvVars(readFileSync(join(root, cfg), 'utf8')) : [];
    if (vars.length) {
      const list = await listDevices(root, true).catch(() => []);
      for (const v of vars) {
        const hit = findDevice(list, v.value);
        if (hit?.kind === 'device' && hit.value !== v.value) {
          console.log(`perfkit-cli run: ${v.name}=${v.value} is a phone's UDID; e2e finds a phone by name, so it gets '${hit.value}'.`);
          runEnvFull[v.name] = hit.value;
        }
      }
    }
  }
  let r: ReturnType<typeof spawnSync>;
  // --device: its own `e2e run` against a config with that device (see device-switch.ts)
  if (flagDevice) {
    const { runByDevice } = await import('./device-switch.ts');
    const { listDevices } = await import('./device.ts');
    const { withoutFiles } = await import('./args.ts');
    const { e2eConfigName } = await import('./e2e-config.ts');
    const { readFileSync, writeFileSync, rmSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const { stopAgentDevice } = await import('./project.ts');
    const ci = args.findIndex((a) => a === '--config' || a.startsWith('--config='));
    const given = ci < 0 ? undefined : args[ci].includes('=') ? args[ci].slice(9) : args[ci + 1];
    const name = given ?? e2eConfigName(root);
    if (!name) {
      console.error('perfkit-cli run: --device needs the e2e config (e2e.config.ts), none found');
      process.exit(2);
    }
    // Cancelling must not leave a derived e2e config behind. Ctrl-C reaches e2e too (same process group): wait for it to exit so
    // runByDevice's cleanup runs. SIGTERM/SIGHUP reach only this process: pass them on. Either way no further device runs start.
    const { spawn } = await import('node:child_process');
    const { readdirSync } = await import('node:fs');
    let cancelled: NodeJS.Signals | undefined;
    let child: import('node:child_process').ChildProcess | undefined;
    const onSignal = (sig: NodeJS.Signals) => {
      cancelled = sig;
      if (sig !== 'SIGINT') child?.kill(sig);
    };
    const signals: NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP'];
    signals.forEach((s) => process.on(s, onSignal));
    try {
      // one run on that device for every selected file (perf.device is only the reference device for budgets, it never picks one)
      const status = await runByDevice([{ device: deviceFlag, files: [...new Set(selectedForRun.flatMap((t) => (t.file ? [t.file] : [])))] }], {
        root,
        args: withoutFiles(args),
        configPath: resolve(root, name),
        readConfig: (p) => readFileSync(p, 'utf8'),
        writeConfig: (p, t) => writeFileSync(p, t),
        removeConfig: (p) => rmSync(p, { force: true }),
        listDevices: () => listDevices(root, true), // unranked: a UDID of a simulator whose name repeats must still resolve
        runE2e: (a) =>
          new Promise<number>((done) => {
            child = spawn('npx', ['--no-install', 'e2e', 'run', ...a], { stdio: 'inherit', cwd: root, env: runEnvFull });
            child.on('error', () => done(1));
            child.on('exit', (code) => done(code ?? 1));
          }),
        listDir: (d) => readdirSync(d),
        cancelled: () => cancelled !== undefined,
        stop: () => stopAgentDevice(process.env.AGENT_DEVICE_STATE_DIR ?? agentDeviceStateDir(root)),
        log: (m) => console.log(m),
      });
      signals.forEach((s) => process.off(s, onSignal));
      process.exit(cancelled ? 130 : status);
    } catch (e) {
      console.error(`perfkit-cli run: ${(e as Error).message}`);
      process.exit(2);
    }
  }
  r = spawnSync('npx', argv, { stdio: 'inherit', cwd: root, env: runEnvFull });
  // The run is over, passed or failed: end this project's agent-device daemon so the next run (another device, other signing) starts clean.
  const { stopAgentDevice } = await import('./project.ts');
  stopAgentDevice(process.env.AGENT_DEVICE_STATE_DIR ?? agentDeviceStateDir(root));
  if (r.error) {
    console.error(`perfkit-cli run: could not run e2e: ${r.error.message}`);
    process.exit(1);
  }
  if (r.status && Object.keys(signing.env).length) {
    const { runnerLogShowsMaxApps, MAX_APPS_MESSAGE } = await import('./runner-signing.ts');
    if (runnerLogShowsMaxApps(startedAt)) console.error(MAX_APPS_MESSAGE);
  }
  process.exit(r.status ?? 1);
}
if (cmd === 'build') {
  const [platform, ...extra] = rest;
  if (platform !== 'ios' && platform !== 'android') {
    console.error(BUILD_USAGE);
    process.exit(2);
  }
  const parsed = parseBuildArgs(extra);
  if (typeof parsed === 'string') {
    console.error(`perfkit-cli build: ${parsed}\n${BUILD_USAGE}`);
    process.exit(2);
  }
  const root = projectRoot();
  {
    // a mismatched e2e / @e2e-dev/mobile / @e2e-dev/core set otherwise fails later with "Cannot find package '@e2e-dev/core'"
    const { versionProblems } = await import('./compat.ts');
    const { packageManager, renderPrerequisites } = await import('./init.ts');
    const bad = versionProblems(root, packageManager(root));
    if (bad.length) {
      console.error(`perfkit-cli build: ${renderPrerequisites(bad)}`);
      process.exit(2);
    }
  }
  const config = await loadPerfConfig(root);
  // Mocks are made here, not by `perfkit-cli run`: load the contracts (registration only), make their fixtures current, record the manifest.
  const { loadAllContracts, filterContracts, syncMocks, writeManifest } = await import('./manifest.ts');
  const { writeBundle } = await import('./bundle.ts');
  let builtTests: import('./manifest.ts').ManifestTest[] = [];
  if (!parsed.dryRun) try {
    const allTests = await loadAllContracts(root);
    const tests = filterContracts(allTests, parsed.filters);
    const clack = await import('@clack/prompts');
    const manifestTests = await syncMocks(root, tests, {
      autoGenerate: config?.mocks?.autoGenerate ?? true,
      allTests,
      progress: { start: (m) => console.log(`perfkit-cli build: ${m}…`), stop: (m, failed) => (failed ? clack.log.error(m) : console.log(`perfkit-cli build: ${m}`)) },
      warn: (m) => console.warn(process.stderr.isTTY && !process.env.NO_COLOR ? `\x1b[33m⚠ ${m}\x1b[0m` : `⚠ ${m}`),
    });
    builtTests = manifestTests;
    console.log(`perfkit-cli build: wrote ${writeManifest(root, manifestTests, new Date(), parsed.filters)} (${manifestTests.length} test${manifestTests.length === 1 ? '' : 's'})`);
    console.log(`perfkit-cli build: wrote ${writeBundle(root, tests)} (mock bundle, one contract per test)`);
    // mocks that can never match (an empty or TODO origin in the app's mocking file) otherwise only show as a console warning in the app
    const { originProblems } = await import('./mocking-origins.ts');
    for (const m of originProblems(root, tests)) console.warn(process.stderr.isTTY && !process.env.NO_COLOR ? `\x1b[33m⚠ ${m}\x1b[0m` : `⚠ ${m}`);
  } catch (e) {
    console.error((e as Error).message.startsWith('perfkit-cli build') ? (e as Error).message : `perfkit-cli build: ${(e as Error).message}`);
    process.exit(2);
  }
  // --device: the device to build for and install on, looked up like perf.device (name, UDID, adb serial, AVD name).
  // ANDROID_SERIAL from the shell still works as a fallback for Android.
  let target: import('./build.ts').BuildTarget | undefined;
  // Default: the device the e2e target configures (mobile({ device })), so the build goes where the run will.
  const { readConfiguredDevices: readDevices } = await import('./e2e-config.ts');
  const configuredDevice = readDevices(root)[platform];
  const explicit = parsed.device ?? (platform === 'android' ? process.env.ANDROID_SERIAL?.trim() || undefined : undefined);
  const wantDevice = parsed.noDevice ? undefined : (explicit ?? configuredDevice);
  if (wantDevice) {
    const { listDevices } = await import('./device.ts');
    const { findDevice } = await import('./device-switch.ts');
    const list = (await listDevices(root, true)).filter((d) => d.platform === platform);
    const hit = findDevice(list, wantDevice);
    // the config's device is a default, not a request: when it is not up, build as before (a named device stays an error)
    const skip = (why: string) => console.warn(`perfkit-cli build ${platform}: the e2e target's device '${wantDevice}' ${why}; building without naming a device.`);
    const down = platform === 'android' && hit !== undefined && !hit.booted;
    if (!hit && !explicit) skip('is not connected');
    else if (down && !explicit) skip('is an emulator that is not running');
    else if (!hit) {
      console.error(`perfkit-cli build ${platform}: no ${platform} device '${wantDevice}' (a name, UDID, adb serial or AVD name; exact). Available: ${list.map((d) => d.label).join(', ') || 'none found'}`);
      process.exit(2);
    } else if (down) {
      console.error(`perfkit-cli build android: '${wantDevice}' is an emulator that is not running, and the build can only install on a running one. Start it (emulator -avd ${hit.value}), then build again.`);
      process.exit(2);
    } else {
      const id = platform === 'android' ? (hit.id ?? hit.value) : hit.id;
      if (!id) {
        console.error(`perfkit-cli build ios: could not tell the UDID of '${wantDevice}'; pass the UDID itself (xcrun simctl list devices, xcrun devicectl list devices).`);
        process.exit(2);
      }
      target = { platform, kind: hit.kind, id, name: hit.name ?? hit.value };
    }
    if (target && config?.build?.[platform] !== undefined) console.warn(`perfkit-cli build: perf.config.ts sets its own ${platform} build command, which perfkit-cli does not point at ${target.name}${platform === 'android' ? ' (it only sets ANDROID_SERIAL)' : ''}: make it install there.`);
  }
  let resolved;
  try {
    resolved = resolveBuild({ platform, root, config, target, extra: parsed.rest, noDevice: parsed.noDevice, androidAbi: platform === 'android' && !parsed.noDevice ? androidTargetAbi(target ? { ...process.env, ANDROID_SERIAL: target.id } : process.env) : undefined });
  } catch (e) {
    console.error((e as Error).message);
    process.exit(2);
  }
  console.log(renderBuild(resolved, platform));
  if (parsed.dryRun) {
    console.log('dry run: nothing executed');
    process.exit(0);
  }
  // no device named: Gradle installs on every connected device and run-android launches on every one
  if (platform === 'android' && !target && !parsed.noDevice && resolved.source !== 'config') {
    const problem = androidTargetProblem(adbSerials(), resolved.env);
    if (problem) {
      console.error(problem);
      process.exit(2);
    }
  }
  // Metro's transform cache ignores env values; clear it so this build neither reads nor leaves inlined PERF_* values.
  resetMetroCache();
  // the lab-mode `pod install` rewrites Podfile.lock: put it back once the build is over, however it ends
  const restorePodfileLock = resolved.podfileLock ? snapshotPodfileLock(resolved.podfileLock) : () => {};
  process.on('exit', restorePodfileLock);
  if (resolved.before) {
    const b = spawnSync(resolved.before.argv[0], resolved.before.argv.slice(1), { stdio: 'inherit', env: resolved.env, cwd: resolved.before.cwd });
    if (b.status !== 0) {
      console.error(`perfkit-cli build: '${resolved.before.argv.join(' ')}' failed${b.error ? `: ${b.error.message}` : ''}`);
      resetMetroCache();
      process.exit(b.status ?? 1);
    }
  }
  const buildStartedAt = Date.now();
  const r = resolved.shell
    ? spawnSync(resolved.shell, { stdio: 'inherit', env: resolved.env, cwd: resolved.cwd, shell: true })
    : await runBuildCommand(resolved.argv, { cwd: resolved.cwd, env: resolved.env });
  resetMetroCache();
  if (r.error) {
    console.error(`perfkit-cli build: could not run '${resolved.argv[0]}': ${r.error.message}`);
    process.exit(1);
  }
  // keep a copy of what was installed, so `perfkit-cli run --device <other>` can install it without a rebuild (kept-build.ts)
  if (r.status === 0) {
    const { configuredBundleId } = await import('./e2e-config.ts');
    const { keepBuild, keptDir } = await import('./kept-build.ts');
    const appId = configuredBundleId(root, platform);
    if (parsed.noDevice) {
      // the app file is all this build is for: without it the build failed
      if (!appId) {
        console.error(`perfkit-cli build: no ${platform} target with app.bundleId in the e2e config, so the built app cannot be told apart`);
        process.exit(1);
      }
      const kept = keepBuild({ root, platform, device: undefined, appId, since: buildStartedAt, tests: builtTests, filters: parsed.filters });
      if (!kept.kept) {
        console.error(`perfkit-cli build: ${kept.keptError}`);
        process.exit(1);
      }
      console.log(`perfkit-cli build: built ${kept.kept.join(', ')} (installed on no device)`);
    } else if (!target || !appId) {
      console.warn(`perfkit-cli build: no copy kept for \`perfkit-cli run --device\`: ${!target ? `no device was named, so it is unknown which one the app went to (build with --device <device>)` : `no ${platform} target with app.bundleId in the e2e config`}.`);
    } else {
      const kept = keepBuild({ root, platform, device: target, appId, since: buildStartedAt, tests: builtTests, filters: parsed.filters });
      console.log(kept.kept ? `perfkit-cli build: kept a copy of the ${platform} build in ${keptDir(root, platform)} (perfkit-cli run --device <device> installs it on another ${platform === 'ios' ? 'simulator' : 'device'} without rebuilding)` : `perfkit-cli build: could not keep a copy (${kept.keptError}); \`perfkit-cli run --device\` on another device will ask for a build there.`);
    }
  }
  process.exit(r.status ?? 1);
}
if (cmd !== 'mocks') {
  console.error(USAGE);
  process.exit(2);
}

const args = parseMocksArgs(rest);
if (typeof args === 'string') {
  console.error(`perfkit-cli mocks: ${args}\n${USAGE}`);
  process.exit(2);
}
process.env.PERF_COLLECT_ONLY = '1';
// Contracts are .ts files in a project without "type": "module"; Node reparses them as ESM and warns on every run. Drop only that warning.
const emitWarning = process.emitWarning.bind(process) as (...a: unknown[]) => void;
process.emitWarning = ((w: unknown, ...a: unknown[]) => {
  const code = (a[0] as { code?: string } | undefined)?.code ?? a[1];
  if (code === 'MODULE_TYPELESS_PACKAGE_JSON' || (w as { code?: string })?.code === 'MODULE_TYPELESS_PACKAGE_JSON') return;
  emitWarning(w, ...a);
}) as typeof process.emitWarning;
const root = projectRoot();
const { contractFiles } = await import('./startup-contract.ts');
const all = await contractFiles(root);
const files = args.files.length
  ? args.files.map((f) => {
      const file = all.find((a) => basename(a) === basename(f));
      if (!file) {
        console.error(`perfkit-cli mocks: no contract '${f}' in performance/ (have: ${all.map((a) => basename(a)).join(', ')})`);
        process.exit(2);
      }
      return file;
    })
  : all;
const { collected } = await import('./collect.ts');
for (const f of files) await import(pathToFileURL(f).href);
{
  const { duplicateTitlesProblem } = await import('./duplicate-titles.ts');
  const dup = duplicateTitlesProblem(collected);
  if (dup) {
    console.error(`perfkit-cli mocks: ${dup}`);
    process.exit(2);
  }
}
const selected = args.grep ? collected.filter((c) => c.title.toLowerCase().includes(args.grep!.toLowerCase())) : collected;
if (args.grep && !selected.length) {
  console.error(`perfkit-cli mocks: no contract title contains '${args.grep}' (have: ${collected.map((c) => c.title).join(' | ')})`);
  process.exit(2);
}
const { resolveMock, pruneFixtures, fixturesInUse } = await import('./fixtures.ts');
const inUse = fixturesInUse(root, collected); // all contracts, so a --grep run never deletes another test's shared fixture
const clackPrompts = await import('@clack/prompts');
const spinnerProgress = (): import('./fixtures.ts').Progress => {
  const s = clackPrompts.spinner();
  return { start: (m) => s.start(m), stop: (m, failed) => (failed ? s.error(m) : s.stop(m)) };
};
const used: { route: string; hash: string }[] = [];
for (const c of selected) {
  for (const [route, spec] of Object.entries(c.mocks)) {
    const m = await resolveMock(route, spec, root, c.title, spinnerProgress(), inUse);
    used.push({ route, hash: m.hash });
    console.log(`${m.status.padEnd(9)} ${c.title} · ${route} → ${m.file} (${m.items} items, hash ${m.hash.slice(0, 10)})`);
  }
}
if (args.prune) {
  const removed = pruneFixtures(root, used);
  for (const r of removed) console.log(`pruned    ${r}`);
  console.log(removed.length ? `pruned ${removed.length} unused fixture(s)` : 'nothing to prune');
}
