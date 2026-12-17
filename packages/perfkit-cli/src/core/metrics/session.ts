import { androidFrameCounter, waitForQuiet, type FrameCounter, type QuietOptions } from './quiet.ts';
import { reduce, reduceLaunch } from './reduce.ts';
import type { LabSink } from './lab/sink.ts';
import { computeFrames } from './lab/frames.ts';
import { unmockedInWindow, unmockedRequests } from './lab/unmocked.ts';
import { computeDisplay, DISPLAY_GRACE_MS, FCP_EVENT, LAUNCH_EVENT, launchIn, type DisplaySpec } from './lab/display.ts';
import { awaitFirstSamples } from './lab/first-run.ts';
import { errorMessage } from './types.ts';
import type { IterationMetrics, MetricsTarget } from './types.ts';

export type Starters = {
  /** The app's rendered-frame counter, for settled(). Android only; undefined elsewhere. */
  frames?(target: MetricsTarget, appId: string): FrameCounter | undefined;
};

/** The real platform collectors. CPU, RAM, frames (jank/hitch) and display events are not here: both platforms stream them from the app's perfkit-sdk lab mode into a LabSink. */
export const deviceStarters: Starters = {
  frames: (target, appId) => (target.platform === 'android' ? androidFrameCounter(target.id, appId) : undefined),
};

export type MetricsSession = {
  /** Synchronous host timestamp (ms). Never waits on a collector. */
  mark(): number;
  /**
   * Reduces the samples around [t0, t1]. Waits only for samples that are still in flight.
   * With `display`, also reads initialDisplay / fullDisplay from the app's events in that window (they need the stream to
   * run a little past t1, since the app reports a draw a moment after it happens).
   */
  window(t0: number, t1: number, display?: DisplaySpec): Promise<IterationMetrics>;
  /**
   * When the screen came to rest after `after` (host ms): the app's last drawn frame once it has drawn nothing for a
   * quiet period. Android reports a pushed screen in the tree while it is still sliding in, so `run` ends mid-slide;
   * this extends the CPU/RAM window over the rest of the animation. Returns `after` on iOS (its tree shows the final
   * frame and `run` already ends after the transition) or when the counter can't be read.
   */
  settled(after: number): Promise<number>;
  /**
   * For an iteration that started the app after host time `t0`: waits until the new process has reported its display (the declared
   * `full`, else its first paint) and returns when that was drawn (host ms). Throws, naming the event that is missing, on timeout.
   */
  launched(t0: number, display?: DisplaySpec): Promise<number>;
  /**
   * Lab sink only: before `mark()` for the window's t0. Makes sure the device is holding its uploads for the measured phase
   * (no network I/O inside t0..t1), waiting for the next hold when the running one is too short. No-op elsewhere.
   */
  beginWindow?(): Promise<void>;
  /** Lab sink only: right after t1, with the measured phase's duration; sizes the next hold. */
  endWindow?(runMs: number): Promise<void> | void;
  stop(): Promise<void>;
  platform: MetricsTarget['platform'];
  /** Where each real metric comes from, for the report. */
  sources: string[];
};

export type StartOptions = {
  target: MetricsTarget;
  appId: string;
  starters?: Starters;
  /** Max wait for late samples in window(). */
  lateMs?: number;
  /** Tuning for settled(). */
  quiet?: Omit<QuietOptions, 'signal'>;
  /** CPU/RAM come from the app's perfkit-sdk lab stream into this sink (already listening; iOS: the app launched with its address, Android: `adb reverse`d). */
  lab: LabSink;
  /** Max wait for the app's first sample (default 15 s). */
  firstSampleMs?: number;
  /** On a first-run miss: show what to accept on the device and keep waiting (default: when stdin/stdout are a TTY); false fails at once. */
  interactive?: boolean;
  /** How long to keep waiting after the first-run note (default 5 min). */
  patienceMs?: number;
  /** Max wait of launched() for the started app to report its display (default 60 s). */
  launchMs?: number;
};

const PID_ATTEMPTS = 20;
const LAB_FIRST_SAMPLE_MS = 15_000;
const LAUNCH_DISPLAY_MS = 60_000;
const LAUNCH_POLL_MS = 50;
/** First hold of a lab test, before a measured phase has been timed (PERFKIT_LAB_HOLD_MS overrides). */
const LAB_DEFAULT_HOLD_MS = 6000;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Starts the collectors once for a test (after the app is open). Throws, with a fix hint, when one cannot start. */
export async function startMetrics(options: StartOptions): Promise<MetricsSession> {
  const { target, appId } = options;
  const starters = options.starters ?? deviceStarters;
  const lateMs = options.lateMs ?? 5000;
  const { lab } = options;
  const abort = new AbortController();
  let labRunMs = 0;
  let labControlled = false;

  const startLab = async (sink: LabSink) => {
    await awaitFirstSamples(sink, { platform: target.platform === 'android' ? 'android' : 'ios', timeoutMs: options.firstSampleMs ?? LAB_FIRST_SAMPLE_MS, interactive: options.interactive, patienceMs: options.patienceMs });
  };

  try {
    await startLab(lab);
  } catch (e) {
    abort.abort();
    throw new Error(`perf: could not start the metrics collectors: ${errorMessage(e)}.`);
  }

  const sources = ['perfkit-lab'];

  const frames = starters.frames?.(target, appId);

  return {
    platform: target.platform,
    sources,
    mark: () => performance.now(),
    settled: (after) => (frames ? waitForQuiet(frames, after, { ...options.quiet, signal: abort.signal }) : Promise.resolve(after)),
    ...{
      async beginWindow() {
        // control channel: the app is told to hold and confirms before t0; the safety net outlasts the longest run so far
        labControlled = await lab.beginControlled(Math.min(Math.max(labRunMs * 2 + 5000, 15_000), 60_000));
        if (labControlled) return;
        if (lab.hold === 0) lab.setHold(Number(process.env.PERFKIT_LAB_HOLD_MS) || LAB_DEFAULT_HOLD_MS);
        // the measured phase is not known yet: ask for a hold with room for the last one (min 1 s)
        await lab.openWindow(Math.max(labRunMs * 1.3 + 300, 1000));
      },
      async endWindow(runMs: number) {
        labRunMs = Math.max(labRunMs, runMs);
        if (labControlled) { await lab.endControlled(); return; }
        lab.setHold(Math.max(Number(process.env.PERFKIT_LAB_HOLD_MS) || 0, labRunMs * 1.6 + 1500, 3000));
      },
    },
    async launched(t0, display) {
      const end = display?.full ?? display?.initial ?? FCP_EVENT;
      const deadline = performance.now() + (options.launchMs ?? LAUNCH_DISPLAY_MS);
      for (;;) {
        const events = lab.ingest.events();
        const launch = launchIn(events, t0, performance.now());
        const shown = launch && events.find((e) => e.name === end && e.epoch === launch.epoch && e.tm >= launch.tm);
        if (shown) return shown.at;
        if (performance.now() >= deadline) throw new Error(`the app was started but did not report ${launch ? `'${end}'` : `its start ('${LAUNCH_EVENT}')`} in time${launch && end !== FCP_EVENT ? ` (does its first screen call performance.measure('${end}', …)?)` : ' (does it call PerformanceAnalytics.init() on start, with autoInjectFCP on?)'}`);
        await sleep(LAUNCH_POLL_MS);
      }
    },
    async window(t0, t1, display) {
      // events ride the sample batches: once samples past t1 + grace are in, so is every event of the window
      const need = display ? t1 + DISPLAY_GRACE_MS : t1;
      const ready = () => (lab.ingest.lastSampleAt() ?? -Infinity) >= need;
      let late: string | undefined;
      if (!ready()) {
        let timer: NodeJS.Timeout | undefined;
        // lab samples reach the sink only when the hold ends: poll, and outlast the hold
        let poll: NodeJS.Timeout | undefined;
        await new Promise<void>((resolve) => {
          const check = () => { if (ready()) resolve(); };
          poll = setInterval(check, 50);
          timer = setTimeout(() => { late = 'timed out waiting for samples after the window'; resolve(); }, lateMs + lab.hold);
        });
        clearTimeout(timer);
        clearInterval(poll);
      }
      // frames and display events are the same on both platforms: the SDK's lab events (`app.frames`, `app.fcp`, the app's measures)
      const events = lab.ingest.events();
      // an iteration that started the app is about the new process alone: its window opens at the process start
      const launch = launchIn(events, t0, t1);
      const from = launch?.at ?? t0;
      const reduced = launch ? reduceLaunch(lab.ingest.cpuSamples(), { at: launch.at, deviceMs: launch.tm, cold: launch.detail?.startType === 'cold' }, t1) : reduce(lab.ingest.cpuSamples(), t0, t1);
      // a starting app cannot be told to hold its uploads, so they are part of every start, on both sides of a comparison
      const leak = !launch && lab?.ioDuring(t0, t1) ? 'the app uploaded lab samples during the window (it ran longer than the hold); CPU/RAM may include network cost' : undefined;
      const why = late ?? leak;
      const framed = computeFrames(events, from, t1);
      const unmocked = unmockedInWindow(unmockedRequests(events), from, t1);
      const shown = display ? computeDisplay(events, t0, t1, display) : undefined;
      // the SDK predates lab events: say so instead of blaming the app's measure name
      if (shown && lab.ingest.eventCount === 0) shown.note = `the app sent no lab events: rebuild it with \`perfkit-cli build ${target.platform}\` against a perfkit-sdk that streams them (lab protocol v2)`;
      return { ...reduced, ...(shown ? { display: shown } : {}), frames: framed, ...(unmocked.length ? { unmocked } : {}), ...(why ? { gap: why } : {}) };
    },
    async stop() {
      await lab?.close();
      abort.abort();
    },
  };
}

