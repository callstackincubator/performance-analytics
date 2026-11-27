import type { LabEvent } from './ingest.ts';

/** The SDK's per-tick frame summary (perfkit-sdk iOS lab mode, iOS 18+): frames committed in one sample interval. */
export const FRAMES_EVENT = 'app.frames';

/**
 * Jank of one iteration. `jank` = % of the frames committed in the window that missed their deadline. `hitch` = presentation time
 * lost to those misses, in ms per second of window. Both null when the app never reported frames (iOS < 18, an SDK without them,
 * Android). `frames` is the (weighted) frame count behind them; an idle window has none, and then `jank` is null and `hitch` 0.
 */
export type Frames = { jank: number | null; hitch: number | null; frames: number; note?: string };

export const EMPTY_FRAMES: Frames = { jank: null, hitch: null, frames: 0 };

const num = (v: string | undefined): number => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : 0;
};

/**
 * Jank and hitch of the iteration measured in host window [t0, t1], from `app.frames` events (each spans `dur` device ms ending at
 * `at`). A bucket that straddles an edge of the window counts in proportion to its overlap, assuming its frames were spread evenly.
 * The same window as CPU/RAM: t0..t1 of the iteration, no screen-transition boundary.
 */
export function computeFrames(events: LabEvent[], t0: number, t1: number): Frames {
  const buckets = events.filter((e) => e.name === FRAMES_EVENT && e.dur !== undefined && e.dur > 0);
  if (!buckets.length) {
    return { ...EMPTY_FRAMES, note: 'the app reported no frames (needs iOS 18+ and a perfkit-sdk that streams `app.frames`: rebuild with `perfkit-cli build ios`)' };
  }
  let frames = 0;
  let late = 0;
  let hitchMs = 0;
  for (const e of buckets) {
    const end = e.at;
    const start = end - (e.dur as number);
    const overlap = Math.min(end, t1) - Math.max(start, t0);
    if (overlap <= 0) continue;
    const w = Math.min(1, overlap / (e.dur as number));
    frames += num(e.detail?.frames) * w;
    late += num(e.detail?.late) * w;
    hitchMs += num(e.detail?.hitchMs) * w;
  }
  const seconds = (t1 - t0) / 1000;
  return {
    jank: frames > 0 ? (late / frames) * 100 : null,
    hitch: seconds > 0 ? hitchMs / seconds : null,
    frames,
  };
}
