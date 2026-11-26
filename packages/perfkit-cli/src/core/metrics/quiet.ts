import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execute = promisify(execFile);

/** Reads the app's cumulative rendered-frame count, or undefined when it can't be read. */
export type FrameCounter = (signal?: AbortSignal) => Promise<number | undefined>;

export type QuietOptions = {
  /** No new frame for this long means the screen is at rest. */
  quietMs?: number;
  /** Gap between readings. */
  pollMs?: number;
  /** Give up after this long and use the last frame seen (a looping animation never goes quiet). */
  maxMs?: number;
  signal?: AbortSignal;
};

/** `Total frames rendered: N` from `dumpsys gfxinfo <package>`. */
export function parseTotalFrames(output: string): number | undefined {
  const m = /Total frames rendered:\s*(\d+)/.exec(output);
  return m ? Number(m[1]) : undefined;
}

/** Android frame counter: HWUI's per-app total from `dumpsys gfxinfo`. ~20-40 ms per read on an emulator. */
export function androidFrameCounter(deviceId: string, appId: string): FrameCounter {
  return async (signal) => {
    try {
      const { stdout } = await execute('adb', ['-s', deviceId, 'shell', 'dumpsys', 'gfxinfo', appId], { encoding: 'utf8', timeout: 5000, maxBuffer: 4 * 1024 * 1024, signal });
      return parseTotalFrames(stdout);
    } catch {
      return undefined;
    }
  };
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Waits until the app stops drawing frames and returns when it drew its last one (host ms, never before `after`).
 * Polls the frame count; the returned time is the reading that first saw the final count, so it overshoots the real
 * last frame by at most one poll. Returns `after` when the counter is unreadable or nothing was drawn.
 */
export async function waitForQuiet(read: FrameCounter, after: number, options: QuietOptions = {}): Promise<number> {
  const { quietMs = 200, pollMs = 50, maxMs = 3000, signal } = options;
  let count = await read(signal);
  if (count === undefined) return after;
  let lastChange = after;
  while (!signal?.aborted) {
    const now = performance.now();
    if (now - lastChange >= quietMs || now - after >= maxMs) break;
    await sleep(pollMs);
    const next = await read(signal);
    if (next === undefined) break;
    if (next !== count) { count = next; lastChange = performance.now(); }
  }
  return lastChange;
}
