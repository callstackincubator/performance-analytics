import { startAndroidCpuMonitor } from './cpu/android.ts';
import { startAndroidFps } from './fps/android.ts';
import type { FrameReading } from './fps/frame-timeline.ts';
import { resolvePid } from './process.ts';
import { androidFrameCounter, waitForQuiet, type FrameCounter, type QuietOptions } from './quiet.ts';
import { reduce } from './reduce.ts';
import type { LabSink } from './lab/sink.ts';
import { computeFrames } from './lab/frames.ts';
import { computeDisplay, DISPLAY_GRACE_MS, EMPTY_DISPLAY, type DisplaySpec } from './lab/display.ts';
import { errorMessage } from './types.ts';
import type { CpuSample, FpsSample, IterationMetrics, MetricsTarget, Monitor } from './types.ts';

type CpuReading = { deviceUs: number; cpuTimeUs: number; memoryBytes: number };
export type Starters = {
  cpu(target: MetricsTarget, pid: number, signal: AbortSignal, onSample: (s: CpuReading) => void): Promise<Monitor>;
  fps(target: MetricsTarget, signal: AbortSignal, onSample: (r: FrameReading) => void): Promise<Monitor>;
  pid(target: MetricsTarget, appId: string, signal: AbortSignal): Promise<number | undefined>;
  /** The app's rendered-frame counter, for settled(). Android only; undefined elsewhere. */
  frames?(target: MetricsTarget, appId: string): FrameCounter | undefined;
};

/** The real platform collectors. CPU/RAM: Android /proc helper over adb (iOS has none here: it streams from the app's perfkit-sdk lab mode into a LabSink). FPS: Android Perfetto FrameTimeline (iOS jank comes from the lab stream). */
export const deviceStarters: Starters = {
  cpu(target, pid, signal, onSample) {
    if (target.platform === 'android') return startAndroidCpuMonitor({ deviceId: target.id, pid, signal, onSample });
    return Promise.reject(new Error('iOS CPU/RAM come from the perfkit-sdk lab sink; this run has none (pass `lab` to startMetrics).'));
  },
  fps(target, signal, onSample) {
    if (target.platform === 'android') return startAndroidFps({ deviceId: target.id, signal, onSample });
    return Promise.reject(new Error('iOS has no FPS collector: frames/jank come from the perfkit-sdk lab sink.'));
  },
  pid: (target, appId, signal) => resolvePid(target, appId, signal),
  frames: (target, appId) => (target.platform === 'android' ? androidFrameCounter(target.id, appId) : undefined),
};

export type MetricsSession = {
  /** Synchronous host timestamp (ms). Never waits on a collector. */
  mark(): number;
  /**
   * Reduces the samples around [t0, t1]. Waits only for samples that are still in flight (Android FPS reads back ~2 s late).
   * With `display` (iOS lab), also reads initialDisplay / fullDisplay from the app's events in that window (they need the stream to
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
   * Lab sink only: before `mark()` for the window's t0. Makes sure the device is holding its uploads for the measured phase
   * (no network I/O inside t0..t1), waiting for the next hold when the running one is too short. No-op elsewhere.
   */
  beginWindow?(): Promise<void>;
  /** Lab sink only: right after t1, with the measured phase's duration; sizes the next hold. */
  endWindow?(runMs: number): Promise<void> | void;
  stop(): Promise<void>;
  /** FPS (Android Perfetto) needs a physical device; false on simulators/emulators and on iOS (fps is then always null). */
  fpsAvailable: boolean;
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
  /** CPU/RAM come from the app's perfkit-sdk lab stream into this sink (already listening, the app launched with its address) instead of the `/proc` collector. Required on iOS. */
  lab?: LabSink;
};

const PID_ATTEMPTS = 20;
const LAB_FIRST_SAMPLE_MS = 15_000;
/** First hold of a lab test, before a measured phase has been timed (PERFKIT_LAB_HOLD_MS overrides). */
const LAB_DEFAULT_HOLD_MS = 6000;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Starts the collectors once for a test (after the app is open). Throws, with a fix hint, when one cannot start. */
export async function startMetrics(options: StartOptions): Promise<MetricsSession> {
  const { target, appId } = options;
  const starters = options.starters ?? deviceStarters;
  const lateMs = options.lateMs ?? 5000;
  const lab = options.lab;
  const abort = new AbortController();
  const cpu: CpuSample[] = [];
  const fpsByKey = new Map<string, FpsSample>();
  const waiters = new Set<() => void>();
  const notify = () => { for (const w of [...waiters]) w(); };
  let epoch = 0;
  let stopping = false;
  let cpuAlive = false;
  let fpsAlive = false;
  let gap: string | undefined;
  let labRunMs = 0;
  let labControlled = false;
  const monitors: Monitor[] = [];

  const startCpu = async (): Promise<Monitor> => {
    let pid: number | undefined;
    for (let i = 0; i < PID_ATTEMPTS && pid === undefined; i++) {
      pid = await starters.pid(target, appId, abort.signal);
      if (pid === undefined) await sleep(500);
    }
    if (pid === undefined) throw new Error(`'${appId}' is not running on the device (could not find its process).`);
    epoch++;
    const mine = epoch;
    const m = await starters.cpu(target, pid, abort.signal, (s) => {
      cpu.push({ at: performance.now(), deviceUs: s.deviceUs, cpuTimeUs: s.cpuTimeUs, memoryBytes: s.memoryBytes, epoch: mine });
      notify();
    });
    monitors.push(m); // registered at once so a failure elsewhere still stops it
    cpuAlive = true;
    void m.closed.then((reason) => {
      cpuAlive = false;
      if (!stopping) { gap = `CPU/RAM collector stopped: ${reason.message}`; void restart(); }
      notify();
    });
    return m;
  };
  // the app may have restarted: re-resolve its pid and begin a new epoch (counters of two processes are never subtracted)
  const restart = async () => {
    for (let attempt = 0; attempt < 3 && !stopping; attempt++) {
      try { await startCpu(); gap = undefined; return; } catch (e) { gap = `CPU/RAM collector restart failed: ${errorMessage(e)}`; await sleep(1000); }
    }
    notify();
  };
  // PERF_NO_FPS=1: A/B switch to measure Perfetto's cost on a phone.
  const fpsAvailable = target.platform === 'android' && target.kind === 'device' && !process.env.PERF_NO_FPS;
  const startFps = async (): Promise<Monitor> => {
    const m = await starters.fps(target, abort.signal, (r) => {
      const key = r.frameTimeline?.intervalEndNs ?? String(r.recordedAt);
      // a late frame revises its original interval: same key replaces
      fpsByKey.set(key, { at: r.recordedAt * 1000, intervalMs: r.interval * 1000, fps: r.fps, key });
      notify();
    });
    monitors.push(m);
    fpsAlive = true;
    void m.closed.then((reason) => { fpsAlive = false; if (!stopping) gap = `FPS collector stopped: ${reason.message}`; notify(); });
    return m;
  };

  const startLab = async (sink: LabSink) => {
    try {
      await sink.waitForSamples(LAB_FIRST_SAMPLE_MS);
    } catch (e) {
      throw new Error(`${errorMessage(e)}. The app must be built with perfkit-cli build ios (lab mode), launched by this run, on the same network as this Mac, with Local Network allowed.`);
    }
  };

  try {
    await Promise.all([lab ? startLab(lab) : startCpu(), fpsAvailable ? startFps() : Promise.resolve(undefined)]);
  } catch (e) {
    stopping = true;
    abort.abort();
    await Promise.allSettled(monitors.map((m) => m.stop()));
    throw new Error(`perf: could not start the metrics collectors: ${errorMessage(e)}.${lab ? '' : ` ${startHint(target)}`}`);
  }

  const sources = [
    lab ? 'perfkit-lab' : 'proc',
    ...(fpsAvailable ? ['perfetto'] : []),
  ];

  const frames = starters.frames?.(target, appId);

  return {
    fpsAvailable,
    platform: target.platform,
    sources,
    mark: () => performance.now(),
    settled: (after) => (frames ? waitForQuiet(frames, after, { ...options.quiet, signal: abort.signal }) : Promise.resolve(after)),
    ...(lab ? {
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
    } : {}),
    async window(t0, t1, display) {
      // events ride the sample batches: once samples past t1 + grace are in, so is every event of the window
      const need = lab && display ? t1 + DISPLAY_GRACE_MS : t1;
      const ready = () => {
        const cpuOk = lab ? (lab.ingest.lastSampleAt() ?? -Infinity) >= need : !cpuAlive || (cpu.length > 0 && cpu[cpu.length - 1].at >= t1);
        const fpsOk = !fpsAlive || [...fpsByKey.values()].some((b) => b.at >= t1);
        return cpuOk && fpsOk;
      };
      let late: string | undefined;
      if (!ready()) {
        let timer: NodeJS.Timeout | undefined;
        // lab samples reach the sink without a notify(), and only when the hold ends: poll, and outlast the hold
        let poll: NodeJS.Timeout | undefined;
        await new Promise<void>((resolve) => {
          const check = () => { if (ready()) { waiters.delete(check); resolve(); } };
          waiters.add(check);
          if (lab) poll = setInterval(check, 50);
          timer = setTimeout(() => { waiters.delete(check); late = 'timed out waiting for samples after the window'; resolve(); }, lab ? lateMs + lab.hold : lateMs);
        });
        clearTimeout(timer);
        clearInterval(poll);
      }
      const reduced = reduce(lab ? lab.ingest.cpuSamples() : cpu, [...fpsByKey.values()], t0, t1);
      const leak = lab?.ioDuring(t0, t1) ? 'the app uploaded lab samples during the window (it ran longer than the hold); CPU/RAM may include network cost' : undefined;
      const why = late ?? gap ?? leak;
      const framed = lab ? computeFrames(lab.ingest.events(), t0, t1) : undefined;
      const shown = display ? (lab ? computeDisplay(lab.ingest.events(), t0, t1, display) : EMPTY_DISPLAY) : undefined;
      // the SDK predates lab events: say so instead of blaming the app's measure name
      if (shown && lab && lab.ingest.eventCount === 0) shown.note = 'the app sent no lab events: rebuild it with `perfkit-cli build ios` against a perfkit-sdk that streams them (lab protocol v2)';
      return { ...reduced, ...(shown ? { display: shown } : {}), ...(framed ? { frames: framed } : {}), ...(why ? { gap: why } : {}) };
    },
    async stop() {
      stopping = true;
      await lab?.close();
      await Promise.allSettled(monitors.map((m) => m.stop()));
      abort.abort();
      notify();
    },
  };
}

function startHint(target: MetricsTarget): string {
  if (target.platform === 'android') return 'Check `adb devices`, that the app is running, and that adb shell can read its /proc counters.';
  return 'Check that the app launched with the lab host and can reach this Mac.';
}
