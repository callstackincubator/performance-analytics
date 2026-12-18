import { describe as e2eDescribe, test } from '@e2e-dev/mobile';
import { expect } from 'e2e';
import type { Agent, App, Locator, Screen } from 'e2e';
import { basename } from 'node:path';
import { loadMock, type ResolvedMock } from './fixtures.ts';
import { checkManifest, mocksHash } from './manifest.ts';
import type { MockSpec } from './mock.ts';
import { aggregate, checkBudgets, round, type Budgets, type Metrics } from './metrics.ts';
import { startMetrics, type MetricsSession } from './core/metrics/session.ts';
import { projectRoot } from './project.ts';
import {
  budgetError,
  crossRunFailures,
  writeReport,
  type IterationRecord,
  type MeasureRecord,
  type MockRecord,
  type NetworkRecord,
  type PerfReport,
  type PhaseRecord,
  type ReferenceRecord,
  type StepRecord,
} from './report.ts';
import { clearAndLaunchApp, contractApp as withContract, launchApp, type LaunchDevice } from './launch.ts';
import { collected } from './collect.ts';
import { getDefaultEnvironment, mergeEnvironment, type EnvironmentConfig, type EnvironmentInput } from './environment.ts';
import { MeasuringPrep } from './measure-prep.ts';
import { runInEnvironment, type EnvironmentOutcome } from './environment-run.ts';
import { targetKindOf } from './environment-capabilities.ts';
import { environmentRecord, withLabState, type DeviceMeta } from './device-meta.ts';
import { readDeviceEnd, readDeviceStart } from './device-meta-probe.ts';
import { enforceDevice } from './device.ts';
import { describeReference, matchReference, runDeviceOf, sessionDeviceName, type ReferenceSpec, type RunDevice } from './reference-device.ts';
import { configuredBundleId, configuredPermissions, configuredTransitionMs, DEFAULT_TRANSITION_MS } from './e2e-config.ts';
import { remainingMs } from './core/wait.ts';
import { callerFile, callerSite, scopes, type BudgetInput, type DeviceInput, type Iterations, type Route } from './scope.ts';
import { breachOp, type MetricKey } from './metrics.ts';
import { STARTUP_MEASURE, STARTUP_TITLE } from './startup-contract.ts';
import { LabSink } from './core/metrics/lab/sink.ts';
import { summarizeThermal, type IterationWindow, type LabWireState } from './core/metrics/lab/state.ts';
import type { DisplaySpec } from './core/metrics/lab/display.ts';
import { canonicalRoute } from './native/route.ts';
import { unmockedInWindow, unmockedRequests, unservedMocks } from './core/metrics/lab/unmocked.ts';
import { DEFAULT_UNMOCKED, type UnmockedPolicy } from './native/contract.ts';
import { LAB_DEFAULT_INTERVAL_MS, labIntervalFromEnv, observerMeta } from './core/metrics/lab/observer.ts';
import { labHostUrl, labSupportProblem, lanAddress } from './core/metrics/lab/support.ts';
import { reverseLabSink } from './android-lab.ts';
import { adbSerialForName, adbSerials, readTargetDevice, targetFromConfig } from './target.ts';

/**
 * @deprecated The options object is kept for one release. Use the scoped calls instead: `perf.mock`, `perf.iterations`,
 * `perf.budget`, `perf.timeout` (file level or inside `perf.describe`). The device the test runs on is `perfkit-cli run --device`, else the e2e target's `mobile({ device })`; `perf.device()` only names the reference device for budgets.
 * Fields given here override the scopes for this one test.
 */
export type PerfOptions = {
  /** @deprecated Use `perf.mock(route, spec)`. `'METHOD /path'` → mock. */
  data?: Record<string, MockSpec>;
  /** @deprecated Use `perf.iterations({ warmup, measured })`. */
  iterations?: Iterations;
  /** @deprecated Use `perf.budget(metric, limits)`. */
  budgets?: Budgets;
  /** @deprecated Use `perf.timeout(ms)`. */
  timeout?: number;
};

export type MeasureSpec = {
  /** The interaction under measurement; repeated every iteration. */
  run: () => unknown | Promise<unknown>;
  /** REQUIRED. Brings the app back to the starting point. Explicit: swap agent.act for deterministic code at will. */
  reset: () => unknown | Promise<unknown>;
  /** Checked after every reset; also what lets e2e's replay cache record an `agent.act` reset. */
  ready?: Locator;
  /** The app measures that end this measure's initial / full display; overrides `perf.display` for this measure. */
  display?: DisplaySpec;
  iterations?: Iterations;
  budgets?: Budgets;
  /**
   * Set it when `run` starts the app (`app.restart()`): the window then covers the new process from its start until it has drawn, i.e.
   * until the app reported this measure's `full` display (`perf.display`), or its first paint when none is declared.
   */
  launch?: boolean;
};

export type Measure = (name: string, spec: MeasureSpec) => Promise<MeasureRecord>;

/** `platform` is the e2e target's platform label: `ios`, `android`, `web`, or an engine's own string. */
export type PerfContext = { agent: Agent; screen: Screen; app: App; device: unknown; platform: string; measure: Measure };
export type PerfBody = (ctx: PerfContext) => Promise<void>;

/** The app id the e2e surface pins for `app.open()` (`pinnedApp`), when the fixture exposes it. */
const pinnedAppOf = (x: unknown): string | undefined => {
  const v = (x as { pinnedApp?: unknown } | null | undefined)?.pinnedApp;
  return typeof v === 'string' && v ? v : undefined;
};

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e)).split('\n')[0].slice(0, 300);

/** Records every agent step with its replay-cache outcome, into whichever phase is current. */
function instrument(agent: Agent, sink: () => StepRecord[]): Agent {
  const wrap = <A extends unknown[], R>(kind: StepRecord['kind'], fn: (...a: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      const t0 = Date.now();
      const rec: StepRecord = { kind, instruction: String(args[0]), ms: 0, source: 'live-judgment', modelCalls: 0 };
      sink().push(rec);
      try {
        const result = await fn(...args);
        if (kind === 'act') {
          const r = result as unknown as { modelCalls: number; cache?: { mode: string; reason?: string } };
          rec.modelCalls = r.modelCalls;
          rec.cacheReason = r.cache?.reason;
          rec.source = r.cache?.mode === 'self-finalized' ? 'cache-replay' : r.cache?.mode === 'agent-concluded' ? 'cache-handoff' : 'model';
        }
        return result;
      } finally {
        rec.ms = Date.now() - t0;
      }
    };
  return {
    act: wrap('act', agent.act.bind(agent)),
    assert: wrap('assert', agent.assert.bind(agent)),
    waitFor: wrap('waitFor', agent.waitFor.bind(agent)),
    extract: wrap('extract', agent.extract.bind(agent) as any) as Agent['extract'],
  };
}

type Session = {
  agent: Agent;
  measure: Measure;
  state: { error?: string; budgetFailures: string[] };
  /** The e2e `app`, except `restart()` relaunches with this test's contract. */
  app: App;
};

/** The reference device `perf.device` names for this platform. */
const deviceFor = (r: { byPlatform: Record<'ios' | 'android', { device?: ReferenceSpec }> }, platform: string | undefined): ReferenceSpec | undefined =>
  platform === 'ios' || platform === 'android' ? r.byPlatform[platform].device : undefined;

/** Registers a perf test. Config comes from the scopes around it (`perf.mock`, `perf.iterations`, …) and perf.config.ts. */
function register(title: string, a: PerfBody | PerfOptions, b?: PerfBody): void {
  const body = typeof a === 'function' ? a : b;
  const options: PerfOptions = typeof a === 'function' ? {} : a;
  if (typeof body !== 'function') throw new Error(`perf('${title}'): expected a test body, perf(title, async ({ screen, measure }) => { … })`);
  const r = scopes.resolve(callerFile(), title);
  // deprecated options object: overrides the scopes for this one test
  Object.assign(r.mocks, options.data);
  Object.assign(r.budgets, options.budgets);
  for (const pl of Object.values(r.byPlatform)) Object.assign(pl.budgets, options.budgets);
  if (options.iterations) r.iterations = options.iterations;
  if (options.timeout !== undefined) r.timeout = options.timeout;
  const fullTitle = r.title;

  if (process.env.PERF_COLLECT_ONLY) {
    collected.push({ title: fullTitle, mocks: { ...r.mocks }, ...(r.runs !== undefined ? { runs: r.runs } : {}), ...(r.unmocked ? { unmocked: r.unmocked } : {}), file: basename(callerFile()), ...(callerSite() ? { site: callerSite() } : {}), ...(r.byPlatform.ios.device || r.byPlatform.android.device ? { devices: { ...(r.byPlatform.ios.device ? { ios: r.byPlatform.ios.device } : {}), ...(r.byPlatform.android.device ? { android: r.byPlatform.android.device } : {}) } as DeviceInput } : {}), environment: { ios: r.byPlatform.ios.environment, android: r.byPlatform.android.environment } });
    return;
  }
  const iterations = r.iterations ?? { warmup: 1, measured: 5 };
  const root = projectRoot();

  // `perfkit-cli run --runs n` (PERFKIT_RUNS) beats perf.runs(n); default 1
  const fromEnv = Number(process.env.PERFKIT_RUNS);
  const runs = Number.isInteger(fromEnv) && fromEnv >= 1 ? fromEnv : (r.runs ?? 1);

  const workers = Number(process.env.PERFKIT_WORKERS);
  if (runs > 1 && workers > 1) {
    throw new Error(`perf('${title}'): ${runs} runs need workers: 1 (runs are sequential and share one device), but workers is ${workers}. Set workers: 1 in perf.config.ts or e2e.config.ts, or drop --workers.`);
  }

  /** One run = one e2e test = a fresh app launch with its own warmup + measured iterations; all runs of this invocation land in one report file. */
  const registerRun = (runIdx: number): void => {
  const t = test.extend<{ perfSession: Session }>({
    perfSession: async ({ app, agent, device, platform }, use) => {
      const startedAt = new Date();
      const setupSteps: StepRecord[] = [];
      let current = setupSteps;
      const measures: MeasureRecord[] = [];
      const state: Session['state'] = { budgetFailures: [] };

      // 1. the installed build must be the one these contracts describe; mocks are made by `perfkit-cli build`, never here
      const stale = checkManifest(root, fullTitle, mocksHash(r.mocks, root, r.unmocked));
      if (stale) throw new Error(stale);
      const resolved: ResolvedMock[] = Object.entries(r.mocks).map(([route, spec]) => loadMock(route, spec, root));
      // the adb serial of an Android target (launch force-stops by serial; metrics read the same device)
      const target = readTargetDevice(root) ?? (await targetFromConfig(root, platform));
      if (target?.platform === 'android' && !target.id) {
        const serials = adbSerials();
        if (serials.length === 1) target.id = serials[0];
        else target.id = adbSerialForName(target.sessionDevice);
      }
      // The session reports no kind for Android; an emulator's adb serial is `emulator-NNNN`, anything else is a phone.
      if (target?.platform === 'android' && target.id) target.kind = target.id.startsWith('emulator-') ? 'emulator' : 'device';
      const appId = pinnedAppOf(device) ?? pinnedAppOf(app) ?? configuredBundleId(root, (target?.platform ?? platform) as 'ios' | 'android');
      // CPU/RAM stream from the app's perfkit-sdk (lab mode) to a sink started here, before the launch. iOS: the launch tells the app the Mac's address.
      // Android: the sink is reached over `adb reverse` on a fixed device port, so the launch carries nothing.
      const labPlatform = target?.platform ?? platform;
      let labSink: LabSink | undefined;
      let labHost: string | undefined;
      let labIntervalMs: number | undefined;
      let labScreenAwake = false;
      let undoReverse: (() => void) | undefined;
      if (labPlatform === 'ios' && !process.env.PERF_COLLECT_ONLY) {
        const problem = labSupportProblem(root);
        if (problem) throw new Error(`iOS CPU/RAM metrics: ${problem}`);
        const address = target?.kind === 'simulator' ? '127.0.0.1' : lanAddress();
        if (!address) throw new Error('iOS CPU/RAM metrics: no network address found for this Mac, so the phone cannot reach the lab sink. Connect to Wi-Fi.');
        labIntervalMs = labIntervalFromEnv();
        labSink = new LabSink();
        labHost = labHostUrl(address, await labSink.listen(Number(process.env.PERFKIT_LAB_PORT) || 0));
      } else if (labPlatform === 'android' && !process.env.PERF_COLLECT_ONLY) {
        if (!target?.id) throw new Error('Android CPU/RAM metrics: no adb serial for the Android target; pin the device in e2e.config.ts or connect a single device.');
        labSink = new LabSink();
        undoReverse = reverseLabSink(target.id, await labSink.listen(Number(process.env.PERFKIT_LAB_PORT) || 0));
      }
      const statePlatform: 'ios' | 'android' | undefined = labPlatform === 'ios' || labPlatform === 'android' ? labPlatform : undefined;
      const launchTarget = () => {
        if (!appId) throw new Error('the app id is unknown: set app.bundleId on the e2e target in e2e.config.ts');
        const serial = target?.id ?? process.env.ANDROID_SERIAL ?? (adbSerials().length === 1 ? adbSerials()[0] : undefined);
        const plat = target?.platform ?? platform;
        return { platform: plat, appId, serial, permissions: plat === 'android' ? configuredPermissions(root, 'android') : undefined, labHost, labIntervalMs, labScreenAwake };
      };
      /** (Re)launches the app on this test's mock contract; the one place that hides the iOS/Android difference. */
      const launchWithContract = async (id: string) => {
        await launchApp(device as LaunchDevice, launchTarget(), id);
      };
      // `app.open()`, `app.restart()` and `app.clearState()` in a test body must land on the same contract (a plain launch carries none)
      const contractApp = withContract(app, {
        launch: () => launchWithContract(fullTitle),
        clearAndLaunch: () => clearAndLaunchApp(device as LaunchDevice, launchTarget(), fullTitle, () => app.clearState()),
      });

      const instrumented = instrument(agent, () => current);
      // real CPU/RAM/frames from the lab stream; started once after app.open() so a marker never waits on a collector
      let metricsSession: MetricsSession | undefined;
      // the e2e runner's `transition` budget (see remainingMs); read from e2e.config.ts once the target is known
      let transitionMs = DEFAULT_TRANSITION_MS;
      const sleepMs = (ms: number) => (ms > 0 ? new Promise<void>((r) => setTimeout(r, ms)) : undefined);
      // lab device state (iOS 3.6, Android 4.4): state before/after, the cooldown wait, and each iteration's window (to place thermal changes)
      const iosDevice = (target?.platform ?? platform) === 'ios' && target?.kind !== 'simulator';
      let envCfg: EnvironmentConfig | undefined;
      let envOutcome: EnvironmentOutcome | undefined;
      let labAfter: LabWireState | undefined;
      const windows: IterationWindow[] = [];
      /** Once per run, before the first measured loop: the cooldown wait, then the "before" snapshot and the in-app environment checks (measure-prep.ts). */
      let prep: MeasuringPrep | undefined;
      const prepareMeasuring = async (): Promise<void> => {
        if (!labSink || !statePlatform) return;
        const sink = labSink;
        prep ??= new MeasuringPrep({ thermal: () => sink.ingest.latestThermal(), snapshot: (tag) => sink.snapshot(tag), now: () => performance.now(), sleep: (ms) => new Promise<void>((r) => setTimeout(r, ms)), log: (m) => console.warn(m), iosDevice, platform: statePlatform, cooldownDevice: iosDevice || statePlatform === 'android', cfg: envCfg, kind: targetKindOf(target), results: envOutcome?.results });
        await prep.ensure();
      };

      const measure: Measure = async (name, spec) => {
        if (typeof spec.reset !== 'function') throw new Error(`measure('${name}'): reset is required (no hidden auto-reset)`);
        const it = spec.iterations ?? iterations;
        await prepareMeasuring();
        // what the display times are read from; both platforms' lab streams carry events
        const displaySpec: DisplaySpec = { ...r.display, ...spec.display };
        const records: IterationRecord[] = [];
        const phase = async (fn: (() => unknown) | null): Promise<PhaseRecord | null> => {
          if (!fn) return null;
          const rec: PhaseRecord = { pass: true, ms: 0, steps: [] };
          current = rec.steps;
          const t0 = Date.now();
          try {
            await fn();
          } catch (e) {
            rec.pass = false;
            rec.error = errMsg(e);
          }
          rec.ms = Date.now() - t0;
          current = setupSteps;
          return rec;
        };
        const measureRec: MeasureRecord = { name, planned: { warmup: it.warmup, measured: it.measured }, iterations: records, aggregate: undefined as any, budgets: [] };
        measures.push(measureRec);
        const samples: Metrics[] = [];
        // CPU/RAM/frames windows are read after the loop: the buffers keep every sample and event, so the wait for the last
        // upload overlaps the following iterations instead of idling inside each one.
        type Real = Awaited<ReturnType<MetricsSession['window']>>;
        const pending: { rec: IterationRecord; promise: Promise<Real>; real?: Real }[] = [];
        const applyReal = (rec: IterationRecord, real: Real) => {
          rec.metrics.cpu = real.cpu == null ? null : round(real.cpu, 1);
          rec.metrics.cpuTime = real.cpuTime == null ? null : round(real.cpuTime, 1);
          rec.metrics.memory = real.memory == null ? null : round(real.memory, 1);
          rec.metrics.jank = real.frames?.jank == null ? null : round(real.frames.jank, 2);
          rec.metrics.hitch = real.frames?.hitch == null ? null : round(real.frames.hitch, 2);
          rec.windowMs = Math.round(real.windowMs);
          rec.sampleCount = real.sampleCount;
          if (real.display) {
            rec.metrics.initialDisplay = real.display.initialDisplay == null ? null : round(real.display.initialDisplay, 1);
            rec.metrics.fullDisplay = real.display.fullDisplay == null ? null : round(real.display.fullDisplay, 1);
            if (real.display.start) rec.displayStart = real.display.start;
            if (real.display.note) rec.displayNote = real.display.note;
          }
          if (real.unmocked?.length) rec.unmocked = real.unmocked;
          if (real.gap) rec.metricsGap = real.gap;
        };

        try {
        for (let n = 0; n < it.warmup + it.measured; n++) {
          // host timestamps immediately around the measured phase; synchronous, so they never delay it
          // lab: the device must be holding its uploads before t0 (waits outside the window)
          // (a launch replaces the process that would be holding them, so there is nothing to arrange)
          if (!spec.launch) await metricsSession?.beginWindow?.();
          const t0 = performance.now();
          let shownAt: number | undefined;
          const run = (await phase(spec.launch ? async () => { await spec.run(); shownAt = await metricsSession?.launched(t0, displaySpec); } : spec.run))!;
          const t1 = shownAt ?? performance.now();
          if (!spec.launch) await metricsSession?.endWindow?.(t1 - t0);
          windows.push({ measure: name, n, phase: n < it.warmup ? 'warmup' : 'measured', t0, t1 });
          // Android: the screen is in the tree while still sliding in, so wait for its last frame before reset and
          // close the CPU/RAM window there. After t1, so `run`'s time is unchanged.
          const t1Metrics = metricsSession && run.pass ? await metricsSession.settled(t1) : t1;
          const reset = run.pass ? (await phase(spec.reset))! : { pass: false, ms: 0, steps: [], error: 'skipped: run failed' };
          const resetDoneAt = performance.now();
          const ready = run.pass && reset.pass ? await phase(spec.ready ? () => expect(spec.ready!).toBeVisible() : null) : null;
          // read later (after the loop); started now so its late-sample timeout runs while the next iteration proceeds
          const windowPromise = metricsSession ? metricsSession.window(t0, t1Metrics, displaySpec) : undefined;
          windowPromise?.catch(() => {}); // never an unhandled rejection if the loop throws first
          // wait 2 (not measured): the later of (a) frames quiet (Android only; iOS returns at once) and (b) the runner's
          // transition budget since reset, so its sleep before the next `run`'s first tap falls here, not inside `run`.
          if (metricsSession) await metricsSession.settled(performance.now());
          if (run.pass) await sleepMs(remainingMs(resetDoneAt, transitionMs, performance.now()));
          const metrics: Metrics = {
            initialDisplay: null,
            fullDisplay: null,
            cpu: null,
            cpuTime: null,
            memory: null,
            jank: null,
            hitch: null,
          };
          const isWarm = n < it.warmup;
          const rec: IterationRecord = {
            n,
            phase: isWarm ? 'warmup' : 'measured',
            run,
            reset,
            ready,
            metrics,
          };
          records.push(rec);
          if (windowPromise) {
            const entry: (typeof pending)[number] = { rec, promise: windowPromise };
            entry.promise = windowPromise.then((real) => { entry.real = real; return real; });
            entry.promise.catch(() => {});
            pending.push(entry);
          }
          const failed = [run, reset, ready].find((p) => p && !p.pass);
          if (failed) {
            const which = !run.pass ? 'run' : !reset.pass ? 'reset' : 'ready';
            throw new Error(`measure('${name}') iteration ${n}: ${which} failed: ${failed.error}`);
          }
        }
        // all iterations done: collect the windows (their samples have long arrived)
        await Promise.all(pending.map((p) => p.promise));
        } finally {
          // on a failure, keep whatever windows already resolved; never wait for the rest
          for (const p of pending) if (p.real) applyReal(p.rec, p.real);
        }
        for (const rec of records) if (rec.phase === 'measured') samples.push(rec.metrics);
        measureRec.aggregate = aggregate(samples);
        measureRec.budgets = checkBudgets(measureRec.aggregate, { ...(target ? r.byPlatform[target.platform].budgets : r.budgets), ...spec.budgets }, notEnforced);
        for (const b of measureRec.budgets) {
          if (b.skipped) console.warn(`perf: measure('${name}') budget ${b.metric}.${b.stat} skipped: ${b.skipped}`);
          // with several runs the budgets gate the cross-run aggregate (checked after the last run); a single run's are informational
          else if (!b.pass && runs === 1) state.budgetFailures.push(`${name}: ${b.metric}.${b.stat} ${b.actual} ${breachOp(b.metric)} ${b.limit}`);
        }
        return measureRec;
      };

      // the device is the e2e target's own `mobile({ device })` (e2e.config.ts); the deprecated `device` option wins. perf builds are always Release.
      const build = 'release';

      // 2. fresh app launch so every perf test starts from the same state
      current = setupSteps;
      let actualDevice = 'default target';
      let deviceMeta: DeviceMeta | undefined;
      // perf.device is the reference device: budgets count only when this run's device is it (decided once, before the first measure)
      const referenceSpec = deviceFor(r, target?.platform ?? platform);
      let runDevice: RunDevice | undefined;
      let reference: ReferenceRecord | undefined;
      let notEnforced: string | undefined;

      try {
        // device environment (perf.environment / perfReporter defaults): applied before the app opens (install: clear-data must precede launch), restored after, even on failure
        const effective = target ? r.byPlatform[target.platform] : r; // per-platform budgets/environment (perf.platform) resolve against the active target
        envCfg = mergeEnvironment(getDefaultEnvironment(), effective.environment);
        labScreenAwake = iosDevice && envCfg?.screen === 'awake';
        const envAppId = pinnedAppOf(device) ?? pinnedAppOf(app) ?? (target ? configuredBundleId(root, target.platform) : undefined);
        try {
          await runInEnvironment(envCfg, target ? { platform: target.platform, kind: target.kind, id: target.id, appId: envAppId } : undefined, root, async () => {
            await launchWithContract(fullTitle);
            try {
              const checked = enforceDevice(root, target?.platform);
              if (checked) actualDevice = checked;
            } catch (e) {
              state.error = errMsg(e);
              throw e;
            }
            if (target) transitionMs = configuredTransitionMs(root, target.platform);
            if (target && !process.env.PERF_COLLECT_ONLY) {
              const id = target.id ?? (target.platform === 'ios' && target.kind === 'simulator' ? 'booted' : undefined);
              try {
                if (!id) throw new Error(`no device id for the ${target.kind}; pin it in e2e.config.ts mobile({ device })`);
                if (!appId) throw new Error('the app id is unknown: set app.bundleId on the e2e target in e2e.config.ts');
                if (!labSink) throw new Error(`no lab sink for the ${target.platform} target`);
                metricsSession = await startMetrics({ target: { platform: target.platform, kind: target.kind, id }, appId, lab: labSink });
              } catch (e) {
                state.error = errMsg(e);
                throw e;
              }
            } else if (!target) {
              console.warn('perf: no e2e agent-device session found; CPU, memory and jank are not measured (reported as n/a).');
            }
            // device profile + state before the measured runs (environment applied, app open); never fails the test
            if (!process.env.PERF_COLLECT_ONLY) {
              const named = sessionDeviceName(target?.sessionDevice) ?? (actualDevice === 'default target' ? undefined : actualDevice);
              if (actualDevice === 'default target' && named) actualDevice = named;
              deviceMeta = await readDeviceStart(target, named);
              if (target) runDevice = runDeviceOf(target, named, deviceMeta);
              if (referenceSpec) {
                const m = runDevice ? matchReference(referenceSpec, runDevice) : { enforced: false, message: `reference device ${describeReference(referenceSpec)}, could not tell which device ran: budgets not enforced`, warnings: [] as string[] };
                reference = { device: referenceSpec, enforced: m.enforced, message: m.message, warnings: m.warnings };
                if (!m.enforced) notEnforced = m.message;
                for (const w of [...(m.enforced ? [] : [m.message]), ...m.warnings]) console.warn(`perf: ${w}`);
              }
            }
            try {
              await use({ agent: instrumented, measure, state, app: contractApp });
            } finally {
              if (labSink && prep?.before) labAfter = await labSink.snapshot('after', 3000);
              if (deviceMeta?.state) {
                // Android: temperatures and CPU caps over adb (the app cannot read them); the in-app readings overlay below
                const after = await readDeviceEnd(target);
                if (after) deviceMeta.state.after = after;
              }
              if (deviceMeta && labSink) deviceMeta = withLabState(deviceMeta, prep?.before, labAfter);
              await metricsSession?.stop().catch(() => {}); // before the environment is restored
            }
          }, { onEnvironment: (o) => { envOutcome = o; } });
        } catch (e) {
          state.error ??= errMsg(e);
          throw e;
        }
      } finally {
        await metricsSession?.stop().catch(() => {});
        await labSink?.close().catch(() => {});
        undoReverse?.();
        const mocks: MockRecord[] = resolved.map((m) => ({
          route: m.route,
          kind: m.kind,
          input: m.input,
          file: m.file,
          hash: m.hash,
          status: m.status,
          generateMs: m.generateMs,
          items: m.items,
        }));
        if (deviceMeta && labSink && statePlatform) {
          const thermal = summarizeThermal(labSink.ingest.events(), windows, labSink.ingest.states(), statePlatform);
          if (thermal) deviceMeta.thermal = thermal;
          if (prep?.cooldown) deviceMeta.cooldown = prep.cooldown;
        }
        if (deviceMeta && envOutcome) deviceMeta.environment = environmentRecord(envOutcome.cfg, envOutcome.enforce, envOutcome.plan, envOutcome.results, { target: envOutcome.kind, cooldown: prep?.cooldown, note: envOutcome.note });
        // every unmocked request the app reported (blocked or passed through), and whether one touched a measured window
        let network: NetworkRecord | undefined;
        {
          const policy: UnmockedPolicy = r.unmocked ?? DEFAULT_UNMOCKED;
          const seen = labSink ? unmockedRequests(labSink.ingest.events()) : [];
          const unserved = labSink ? unservedMocks(labSink.ingest.events(), mocks.map((m) => m.route), canonicalRoute) : [];
          if (policy !== DEFAULT_UNMOCKED || seen.length || unserved.length) {
            const measuredWindows = windows.filter((w) => w.phase === 'measured');
            const requests = seen.map((q) => ({
              time: new Date(performance.timeOrigin + q.startAt).toISOString(),
              method: q.method,
              url: q.url,
              policy: q.policy,
              ...(q.endTm !== undefined ? { inFlightMs: Math.max(0, Math.round(q.endTm - q.startTm)) } : {}),
              inMeasuredWindow: measuredWindows.some((w) => unmockedInWindow([q], w.t0, w.t1).length > 0),
            }));
            const flaggedIterations = measuredWindows.filter((w) => seen.some((q) => unmockedInWindow([q], w.t0, w.t1).length > 0)).length;
            network = { unmocked: policy, requests, flaggedIterations, ...(unserved.length ? { unservedMocks: unserved } : {}) };
          }
        }
        const report: PerfReport = {
          title: fullTitle,
          startedAt: startedAt.toISOString(),
          durationMs: Date.now() - startedAt.getTime(),
          status: state.error || state.budgetFailures.length ? 'failed' : 'passed',
          error: state.error ?? (state.budgetFailures.length ? budgetError(state.budgetFailures) : undefined),
          device: actualDevice,
          build,
          metricSources: metricsSession?.sources ?? [],
          ...(metricsSession ? { platform: metricsSession.platform } : {}),
          ...(deviceMeta ? { deviceMeta } : {}),
          ...(runDevice ? { runDevice } : {}),
          ...(reference ? { reference } : {}),
          ...(labSink ? { labObserver: observerMeta(labIntervalMs ?? LAB_DEFAULT_INTERVAL_MS, measures, labPlatform === 'android' ? { readUs: labSink.ingest.lastReadUs } : undefined) } : {}),
          iterations,
          setup: { steps: setupSteps },
          mocks,
          ...(network ? { network } : {}),
          measures,
        };
        const merged = writeReport(root, report, { run: runIdx, planned: runs });
        // last run: the pooled cross-run budgets decide (earlier runs can't know the final aggregate)
        const crossFail = runIdx === runs - 1 && !state.error ? crossRunFailures(merged.crossRun) : [];
        if (crossFail.length) throw new Error(`perf budgets exceeded across ${runs} runs: ${crossFail.join('; ')}`);
      }
    },
  });

  t(title, { tags: ['perf'], timeout: r.timeout ?? 20 * 60_000 }, async ({ perfSession, screen, app, device, platform }) => {
    scopes.begin(); // config calls (perf.mock, …) throw while the body runs
    try {
      await body({ agent: perfSession.agent, screen, app: perfSession.app, device, platform, measure: perfSession.measure });
    } catch (e) {
      perfSession.state.error = errMsg(e);
      throw e;
    } finally {
      scopes.end();
    }
    if (perfSession.state.budgetFailures.length) {
      throw new Error(`perf budgets exceeded: ${perfSession.state.budgetFailures.join('; ')}`);
    }
  });
  };

  if (runs === 1) registerRun(0);
  // several runs: each under `run i/n`, so the test title (what `--grep`, the mock bundle check and fixtures match) stays the same
  else for (let i = 0; i < runs; i++) e2eDescribe(`run ${i + 1}/${runs}`, () => registerRun(i));
}

export type StartupOptions = {
  /** The test's title (default `app startup`). */
  title?: string;
};

/** Registers the app start test: every iteration starts the app from a stopped process. See `perf.startup`. */
function startup(options: StartupOptions = {}): void {
  register(options.title ?? STARTUP_TITLE, async ({ app, measure }) => {
    await measure(STARTUP_MEASURE, { launch: true, run: () => app.restart(), reset: () => {} });
  });
}

type Perf = {
  /** Registers a test. Config (`perf.mock`, …) comes from the scope it sits in. */
  (title: string, body: PerfBody): void;
  /** @deprecated Use scoped calls (`perf.mock`, `perf.iterations`, `perf.budget`, `perf.timeout`) (the device is the e2e target's `mobile({ device })`). Kept for one release. */
  (title: string, options: PerfOptions, body: PerfBody): void;
  /**
   * Registers the app start test, no body needed: every iteration stops the app and starts it again, and is measured from the process
   * start until the first paint (`initialDisplay`), or until the app's own measure when `perf.display({ full: 'home.lcp' })` names one
   * (`fullDisplay`). Every other metric covers the same stretch. A project without any contract runs this test by default.
   */
  startup(options?: StartupOptions): void;
  /** Groups tests under a title (`describe › test`); config calls inside apply to its tests only. The body must be synchronous. */
  describe(title: string, body: () => void): void;
  /** Mock `route` for the tests in this scope. Per route, an inner scope replaces an outer one. */
  mock(route: Route, spec: MockSpec): void;
  /** `{ warmup, measured }` for the tests in this scope (default `{ warmup: 1, measured: 5 }`); an inner scope replaces an outer one. */
  iterations(iterations: Iterations): void;
  /** How many times each test in this scope runs end to end (default 1): every run is a fresh app launch with its own warmup + measured iterations. The report shows each run as its own table plus p50/p95 across runs (pooled and median-of-runs); budgets gate the pooled aggregate. `perfkit-cli run --runs n` overrides it. */
  runs(runs: number): void;
  /** The app's own `performance.measure` (or mark) names whose end is the screen's initial / full display: `perf.display({ full: 'posts.lcp' })`. fullDisplay = the time from the start (cold launch: `app.launchStart`; in-app navigation: the SDK's route-change mark at the interaction) to the end of that measure; initialDisplay = the same to `initial`, which defaults to `app.fcp` on a cold launch. A missing event gives n/a. The inner scope merges over the outer, per key. */
  display(spec: DisplaySpec): void;
  /** p50/p95 limit for one metric (ms for displays, % of one core for cpu, ms of CPU for cpuTime, peak MB for memory, % of frames that missed their deadline for jank (iOS 18+ on iOS), ms lost to those frames per second for hitch (skipped with a warning where the app reported no frames)). Per metric, an inner scope replaces an outer one. Per platform in one call: `perf.budget('jank', { ios: { p50: 2, p95: 10 }, android: { p50: 5, p95: 15 } })` (either key optional), the same as wrapping each in `perf.platform`. */
  budget(metric: MetricKey, limits: BudgetInput): void;
  /** What happens to a request no mock serves, for the tests in this scope: `'block'` (default) answers 503, `'passthrough'` sends it to the real network. Either way every such request is recorded with a timestamp, and the report flags the run when one starts or is in flight inside a measured window. An inner scope replaces an outer one. */
  network(options: { unmocked: UnmockedPolicy }): void;
  /** Test timeout in ms (default 20 min). */
  timeout(ms: number): void;
  /**
   * The REFERENCE device: the one the budgets in this scope were measured on, per platform. It does **not** choose the device a test runs
   * on (that is `perfkit-cli run --device`, else `mobile({ device })` in e2e.config.ts) and it never fails a run: the test runs anywhere.
   * - On the reference device the budgets are enforced (pass or fail, exit code) as usual.
   * - On any other device the run prints one warning ("reference device Pixel 8, ran on Pixel 6: budgets not enforced"), and the console,
   *   HTML report and JSON show each budget as `not enforced` (neither pass nor fail, not counted in the exit code).
   * - Without `perf.device` (or without an entry for the platform), budgets are enforced on every device.
   *
   * The only accepted shape is one object per platform (either key optional); `kind` is required:
   * ```ts
   * perf.device({
   *   ios: { name: 'iPhone 17 Pro', kind: 'simulator' },        // kind: 'simulator' | 'device'
   *   android: { name: 'Pixel 8', kind: 'device', os: 'Android 15' }, // kind: 'emulator' | 'device'
   * });
   * ```
   * A device is the reference when it has the same platform, the same kind (simulator/emulator vs physical: simulator numbers are not phone
   * numbers) and the same model. `name` is the device's name or model (exact, case-insensitive; an AVD `Pixel_8` counts as `Pixel 8`), or a
   * UDID / adb serial. `os` is optional: the same model on another OS version only warns, budgets stay enforced.
   * A string, a top-level `{ name, kind }` or a string per platform throws at load with the line to migrate to.
   * An inner scope replaces an outer one per platform. The report records the device that ran (`runDevice`) and the reference (`reference`).
   */
  device(device: DeviceInput): void;
  /** Device environment for the tests in this scope: applied before each test's runs, restored after. Overrides `perfReporter({ environment })` key by key. */
  environment(config: EnvironmentInput): void;
  /** Applies the `perf.budget` / `perf.environment` calls in `body` to one platform's runs only, e.g. `perf.platform('ios', () => perf.budget('fullDisplay', { p50: 1200 }))` (display values differ per platform). They win over the same scope's platform-independent calls. In `perf.environment` any option can also be per platform: `{ install: { ios: 'keep', android: 'clear-data' } }`. The body must be synchronous. */
  platform(platform: 'ios' | 'android', body: () => void): void;
};

/**
 * `perf(title, body)` registers a performance test. The scoped calls below configure the tests registered after them,
 * at file level or inside `perf.describe`. They run while the file loads (like e2e's `describe`) and throw if called
 * inside a running test; that is also why `perfkit-cli mocks` can resolve fixtures by importing the file only.
 */
export const perf: Perf = Object.assign(register, {
  startup,
  describe(title: string, body: () => void): void {
    const file = callerFile();
    if (process.env.PERF_COLLECT_ONLY) scopes.describe(title, body, file);
    else e2eDescribe(title, () => scopes.describe(title, body, file));
  },
  mock(route: Route, spec: MockSpec): void {
    scopes.mock(route, spec, callerFile());
  },
  iterations(iterations: Iterations): void {
    scopes.iterations(iterations, callerFile());
  },
  runs(runs: number): void {
    scopes.runs(runs, callerFile());
  },
  budget(metric: MetricKey, limits: BudgetInput): void {
    scopes.budget(metric, limits, callerFile());
  },
  display(spec: DisplaySpec): void {
    scopes.display(spec, callerFile());
  },
  network(options: { unmocked: UnmockedPolicy }): void {
    scopes.network(options, callerFile());
  },
  timeout(ms: number): void {
    scopes.timeout(ms, callerFile());
  },
  device(device: DeviceInput): void {
    scopes.device(device, callerFile());
  },
  environment(config: EnvironmentInput): void {
    scopes.environment(config, callerFile());
  },
  platform(platform: 'ios' | 'android', body: () => void): void {
    scopes.platform(platform, body, callerFile());
  },
}) as Perf;
