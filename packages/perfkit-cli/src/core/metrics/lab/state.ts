/**
 * iOS device state from the app's lab stream (ticket 3.6), pure half: the wire shape of a `states` entry, its conversion to a
 * `DeviceState`, thermal-change bookkeeping and the cooldown wait. The app (perfkit-sdk, LabDeviceState.swift) collects the state
 * on a `snapshot` control command, never inside a measurement window; the thermal state itself rides every batch.
 */
import type { DeviceState, Reading } from '../../../device-meta.ts';
import type { LabEvent } from './ingest.ts';

/** Launch argument that makes the app disable its idle timer for the lab session. Passed only when `perf.environment({ screen: 'awake' })` is set. */
export const LAB_SCREEN_ARG = 'PERFKIT_LAB_SCREEN_AWAKE';
/** The SDK's event for a `ProcessInfo.thermalState` change (`detail`: from, to). */
export const THERMAL_EVENT = 'app.thermal';
/** `ProcessInfo.ThermalState` by raw value. */
export const THERMAL_NAMES = ['nominal', 'fair', 'serious', 'critical'] as const;
export const thermalName = (n: number | undefined): string => (n === undefined ? 'unknown' : (THERMAL_NAMES[n] ?? 'unknown'));

/** One entry of `states` in a lab batch. Readings the device cannot give are absent. */
export type LabWireState = {
  /** Id of the `snapshot` command it answers. */
  id: number;
  /** `before` / `after` (what the host asked for). */
  tag: string;
  tm: number;
  thermal?: number;
  lowPower?: boolean;
  /** 0..1 */
  batteryLevel?: number;
  batteryState?: string;
  /** 0..1 */
  brightness?: number;
  availMemBytes?: number;
  physMemBytes?: number;
  maxFps?: number;
  network?: string;
  reduceMotion?: boolean;
  idleTimerDisabled?: boolean;
};

const reading = <T>(v: T | undefined, why: string): Reading<T> => (v === undefined ? { unavailable: why } : { value: v });
const onOff = (v: boolean | undefined, why: string): Reading<'on' | 'off'> => (v === undefined ? { unavailable: why } : { value: v ? 'on' : 'off' });

/** The wire state as the report's `DeviceState`. Temperatures and CPU caps have no iOS reading and say so. */
export function toDeviceState(s: LabWireState, at: string): DeviceState {
  const none = (what: string): Reading<never> => ({ unavailable: `${what} is not readable on iOS` });
  const thermal = s.thermal !== undefined && s.thermal >= 0 && s.thermal < THERMAL_NAMES.length ? s.thermal : undefined;
  return {
    at,
    thermalStatus: reading(thermal, 'the app reported no thermal state'),
    skinC: none('skin temperature'),
    batteryC: none('battery temperature'),
    apC: none('AP temperature'),
    batteryLevel: reading(s.batteryLevel === undefined ? undefined : Math.round(s.batteryLevel * 100), 'the OS reports no battery level (simulator, or monitoring unavailable)'),
    charging: reading(s.batteryState === 'unknown' ? undefined : s.batteryState, 'the OS reports no battery state'),
    lowPower: onOff(s.lowPower, 'the app reported no Low Power Mode state'),
    cpuCaps: none('CPU frequency caps'),
    brightness: reading(s.brightness === undefined ? undefined : Math.round(s.brightness * 100), 'the app reported no brightness'),
    availableMemoryMb: reading(s.availMemBytes === undefined ? undefined : Math.round(s.availMemBytes / 1048576), 'os_proc_available_memory reported nothing'),
    network: reading(s.network === 'unknown' ? undefined : s.network, 'the app reported no network path'),
    reduceMotion: onOff(s.reduceMotion, 'the app reported no Reduce Motion state'),
    screenAwake: onOff(s.idleTimerDisabled, 'the app reported no idle-timer state'),
  };
}

/** `physicalMemory` and the screen's max frame rate: device constants for the profile. */
export function profileExtras(s: LabWireState | undefined): { ramMb: Reading<number>; maxFps: Reading<number> } {
  return {
    ramMb: reading(s?.physMemBytes === undefined ? undefined : Math.round(s.physMemBytes / 1048576), 'the app reported no physical memory'),
    maxFps: reading(s?.maxFps, 'the app reported no screen frame rate'),
  };
}

// ---------------------------------------------------------------- thermal changes

/** One iteration's measured window on the host timeline (`performance.now()` ms). */
export type IterationWindow = { measure: string; n: number; phase: 'warmup' | 'measured'; t0: number; t1: number };
export type ThermalChange = { from: string; to: string; /** Where it fell: an iteration window, or between windows. */ measure?: string; iteration?: number; phase?: 'warmup' | 'measured'; during: 'iteration' | 'between iterations' };
export type ThermalRecord = { /** Hottest state seen: every snapshot, every change event, and the state before the first change. */ worst: string; changes: ThermalChange[] };

const rank = (name: string): number => THERMAL_NAMES.indexOf(name as (typeof THERMAL_NAMES)[number]);

/** Thermal changes (the SDK's `app.thermal` events) placed in the iteration window they fell in, plus the worst state reached. */
export function summarizeThermal(events: LabEvent[], windows: IterationWindow[], snapshots: LabWireState[]): ThermalRecord | undefined {
  const changes: ThermalChange[] = [];
  const seen: number[] = snapshots.map((s) => s.thermal).filter((t): t is number => t !== undefined && t >= 0);
  for (const e of events) {
    if (e.name !== THERMAL_EVENT) continue;
    const from = e.detail?.from ?? 'unknown';
    const to = e.detail?.to ?? 'unknown';
    for (const n of [rank(from), rank(to)]) if (n >= 0) seen.push(n);
    const w = windows.find((x) => e.at >= x.t0 && e.at <= x.t1);
    changes.push(w ? { from, to, measure: w.measure, iteration: w.n, phase: w.phase, during: 'iteration' } : { from, to, during: 'between iterations' });
  }
  if (!seen.length) return undefined;
  return { worst: thermalName(Math.max(...seen)), changes };
}

export function thermalChangeLabel(c: ThermalChange): string {
  const where = c.during === 'iteration' ? `measure \`${c.measure}\` iteration ${c.iteration} (${c.phase})` : 'between iterations';
  return `${c.from}→${c.to} in ${where}`;
}

// ---------------------------------------------------------------- cooldown

export type CooldownOutcome = 'nominal-at-start' | 'cooled' | 'timed-out' | 'unreadable';
/** What one run's wait did: the state when waiting started, the time waited, and the state when measuring began. */
export type CooldownRecord = { timeoutMs: number; outcome: CooldownOutcome; startState: string; endState: string; waitedMs: number };

export const DEFAULT_COOLDOWN_TIMEOUT_MS = 120_000;
/** A thermal reading older than this (the batches come every 250 ms outside windows) means the app went quiet. */
export const THERMAL_STALE_MS = 3000;

export type CooldownDeps = {
  /** Newest thermal reading (raw 0..3) and the host time it arrived. */
  read: () => { value: number; at: number } | undefined;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  /** Called about every `progressMs` while waiting. */
  progress?: (msg: string) => void;
  pollMs?: number;
  progressMs?: number;
};

/**
 * Waits until the thermal state reads nominal, at most `timeoutMs`. Nothing waits when it already does. A state the app stopped
 * reporting counts as unreadable, not as nominal. Pure over its deps; perf.ts wires it to the lab stream.
 */
export async function waitForNominal(timeoutMs: number, d: CooldownDeps): Promise<CooldownRecord> {
  const poll = d.pollMs ?? 500;
  const progressEvery = d.progressMs ?? 15_000;
  const start = d.now();
  const fresh = () => {
    const r = d.read();
    return r && d.now() - r.at <= THERMAL_STALE_MS && r.value >= 0 ? r.value : undefined;
  };
  const done = (outcome: CooldownOutcome, startState: string, last: string): CooldownRecord => ({ timeoutMs, outcome, startState, endState: last, waitedMs: Math.round(d.now() - start) });
  // the first reading may still be on its way (the app just launched)
  let first = fresh();
  while (first === undefined && d.now() - start < Math.min(timeoutMs, 5000)) {
    await d.sleep(poll);
    first = fresh();
  }
  if (first === undefined) return done('unreadable', 'unknown', 'unknown');
  const startState = thermalName(first);
  if (first === 0) return done('nominal-at-start', startState, startState);
  let last = first;
  let nextProgress = start + progressEvery;
  while (d.now() - start < timeoutMs) {
    await d.sleep(poll);
    const v = fresh();
    if (v === undefined) continue;
    last = v;
    if (v === 0) return done('cooled', startState, thermalName(v));
    if (d.now() >= nextProgress) {
      d.progress?.(`cooling: thermal state ${thermalName(v)}, waited ${Math.round((d.now() - start) / 1000)} s of ${Math.round(timeoutMs / 1000)} s`);
      nextProgress += progressEvery;
    }
  }
  return done('timed-out', startState, thermalName(last));
}

/** The warning (or failure) a wait that did not reach nominal produces; undefined when it did. */
export function cooldownProblem(c: CooldownRecord): string | undefined {
  if (c.outcome === 'timed-out') return `cooldown timed out after ${Math.round(c.waitedMs / 1000)} s (${Math.round(c.timeoutMs / 1000)} s allowed): thermal state was ${c.startState} when waiting started and ${c.endState} when measuring began`;
  if (c.outcome === 'unreadable') return 'cooldown could not read the thermal state from the app, so it did not wait';
  return undefined;
}
