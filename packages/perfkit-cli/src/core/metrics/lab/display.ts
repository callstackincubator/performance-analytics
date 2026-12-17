import type { LabEvent } from './ingest.ts';

/**
 * What a test declares with `perf.display(...)`: the app's own `performance.measure` (or `performance.mark`) names whose end is the
 * screen's initial and full display. `initial` defaults to `app.fcp` (the SDK's first contentful paint) on cold-launch
 * iterations; on navigation iterations there is no default, so declare it to get an initialDisplay there.
 */
export type DisplaySpec = { initial?: string; full?: string };

/** SDK-owned events (perfkit-sdk, iOS lab mode). */
export const LAUNCH_EVENT = 'app.launchStart';
export const FCP_EVENT = 'app.fcp';
/** Stamped by the SDK's React Navigation integration the moment the route changes, i.e. at the interaction that navigates. */
export const ROUTE_EVENT = 'app.navigation.route-change';

/** What the display times are measured from. `launch`: `app.launchStart` (cold start). `route`: the SDK's route-change mark. `measure`: the declared measure's own start (no mark in the window). */
export type DisplayStart = 'launch' | 'route' | 'measure';

export type Display = { initialDisplay: number | null; fullDisplay: number | null; start?: DisplayStart; note?: string };

export const EMPTY_DISPLAY: Display = { initialDisplay: null, fullDisplay: null };

/** The host clock may place an event this much before t0 and still belong to the iteration (clock error, ~10 ms; the runner's pause after reset is longer). */
export const DISPLAY_SLACK_MS = 100;
/** `run` may return before the JS side has reported the draw it waited for; events this much after t1 still belong to the iteration. */
export const DISPLAY_GRACE_MS = 1500;

export type DisplayOptions = { slackMs?: number; graceMs?: number };

const inIteration = (events: LabEvent[], t0: number, t1: number, opts: DisplayOptions): LabEvent[] => {
  const lo = t0 - (opts.slackMs ?? DISPLAY_SLACK_MS);
  const hi = t1 + (opts.graceMs ?? DISPLAY_GRACE_MS);
  return events.filter((e) => e.at >= lo && e.at <= hi).sort((a, b) => a.tm - b.tm);
};

/**
 * The app start inside host window [t0, t1], when the iteration launched the app. The SDK reports a start twice, at the same time: its
 * JS side as a mark, its native side with the start type. The native one wins; the mark may be all there is until the first paint.
 */
export const launchIn = (events: LabEvent[], t0: number, t1: number, opts: DisplayOptions = {}): LabEvent | undefined => {
  const starts = inIteration(events, t0, t1, opts).filter((e) => e.name === LAUNCH_EVENT);
  return starts.find((e) => e.kind === 'native') ?? starts[0];
};

/**
 * initialDisplay and fullDisplay of the iteration measured in host window [t0, t1], from the device's events.
 *
 * Membership uses the host time of each event (the clock map, error of a few ms), but every duration is a difference of two device
 * timestamps (`tm`), so it carries no clock-map error at all.
 *
 * Start of the clock:
 *  - A cold-launch iteration has `app.launchStart` inside the window: durations run from it (the process start; on a prewarmed
 *    launch the first activation). initialDisplay defaults to `app.fcp`.
 *  - A navigation iteration has no launch event: durations run from the SDK's route-change mark (`app.navigation.route-change`)
 *    inside the window, stamped on the device at the navigation itself. Not the host's t0: that is taken before the harness
 *    sends the tap, and the tap takes tens to hundreds of ms to arrive, which is not app time.
 *  - With neither mark, each declared measure reports its own duration (the start the app gave it).
 *
 * A missing event gives null, never a guess.
 */
export function computeDisplay(events: LabEvent[], t0: number, t1: number, spec: DisplaySpec = {}, opts: DisplayOptions = {}): Display {
  const inWindow = inIteration(events, t0, t1, opts);

  const launch = inWindow.find((e) => e.name === LAUNCH_EVENT);
  const route = launch ? undefined : inWindow.find((e) => e.name === ROUTE_EVENT);
  const origin = launch ?? route;
  const start: DisplayStart = launch ? 'launch' : route ? 'route' : 'measure';
  const initialName = spec.initial ?? (launch ? FCP_EVENT : undefined);

  // the first event of that name after the start, from the same process
  const find = (name: string | undefined): LabEvent | undefined =>
    name === undefined ? undefined : inWindow.find((e) => e.name === name && (!origin || (e.epoch === origin.epoch && e.tm >= origin.tm)));
  const since = (e: LabEvent | undefined): number | null => {
    if (!e) return null;
    const v = origin ? e.tm - origin.tm : e.dur;
    return v !== undefined && Number.isFinite(v) && v >= 0 ? v : null;
  };

  const initial = find(initialName);
  const full = find(spec.full);
  const out: Display = { initialDisplay: since(initial), fullDisplay: since(full), start };
  const missing = [spec.full && !full ? spec.full : undefined, spec.initial && !initial ? spec.initial : undefined].filter((n): n is string => !!n);
  if (missing.length) out.note = `no ${missing.map((n) => `'${n}'`).join(' / ')} event in the window (does the app call performance.measure('${missing[0]}', …) when that screen draws?)`;
  return out;
}
