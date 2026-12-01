import { MOCK_READY, MOCK_SERVED, UNMOCKED_END, UNMOCKED_START, type UnmockedPolicy } from '../../../native/contract.ts';
import type { LabEvent } from './ingest.ts';

/**
 * Requests no mock served, as the in-app interceptor reports them: two `performance.mark`s per request, `perfkit.unmocked.start#<id>
 * <policy> <METHOD> <url>` (url without query or hash) when it starts and `perfkit.unmocked.end#<id>` when it settles. They ride the lab
 * stream like the app's own marks, on the device clock, so a request can be placed against a measured window. Entries are
 * `performance.mark` names (the SDK forwards name and time only), hence the packing into the name.
 */
export type UnmockedRequest = {
  id: number;
  method: string;
  url: string;
  /** What the interceptor did with it: `block` (503) or `passthrough` (real network). */
  policy: UnmockedPolicy;
  /** Device monotonic ms when the request started, and when it settled (undefined: no end was reported, so it was still in flight). */
  startTm: number;
  endTm?: number;
  /** Host `performance.now()` ms of the start and, when known, the end. */
  startAt: number;
  endAt?: number;
  epoch: number;
};

const START = new RegExp(`^${UNMOCKED_START.replace(/\./g, '\\.')}#(\\d+) (block|passthrough) ([A-Z]+) (.+)$`);
const END = new RegExp(`^${UNMOCKED_END.replace(/\./g, '\\.')}#(\\d+)$`);

/** Every unmocked request in `events`, oldest first. An end without a start (a relaunch cut the stream) is dropped. */
export function unmockedRequests(events: readonly LabEvent[]): UnmockedRequest[] {
  const open = new Map<string, UnmockedRequest>();
  const out: UnmockedRequest[] = [];
  for (const e of [...events].sort((a, b) => a.tm - b.tm)) {
    const s = START.exec(e.name);
    if (s) {
      const r: UnmockedRequest = { id: Number(s[1]), policy: s[2] as UnmockedPolicy, method: s[3], url: s[4], startTm: e.tm, startAt: e.at, epoch: e.epoch };
      open.set(`${e.epoch}:${r.id}`, r);
      out.push(r);
      continue;
    }
    const m = END.exec(e.name);
    const r = m ? open.get(`${e.epoch}:${m[1]}`) : undefined;
    if (r) {
      r.endTm = e.tm;
      r.endAt = e.at;
      open.delete(`${e.epoch}:${r.id}`);
    }
  }
  return out;
}

/** A request that started, or was still in flight, inside a measured window. */
export type UnmockedHit = { method: string; url: string; policy: UnmockedPolicy; /** Started inside the window (else it was already in flight when the window opened). */ startedInside: boolean; /** ms the request was in flight (undefined: never reported finished). */ inFlightMs?: number };

/**
 * The requests that overlap the host window [t0, t1]: started inside it, or started before it and had not settled by t0 (a request
 * with no end reported counts as still in flight). A request that settled before t0 or started after t1 does not.
 */
export function unmockedInWindow(requests: readonly UnmockedRequest[], t0: number, t1: number): UnmockedHit[] {
  return requests
    .filter((r) => r.startAt <= t1 && (r.endAt === undefined || r.endAt >= t0))
    .map((r) => ({ method: r.method, url: r.url, policy: r.policy, startedInside: r.startAt >= t0, ...(r.endTm !== undefined ? { inFlightMs: Math.max(0, Math.round(r.endTm - r.startTm)) } : {}) }));
}

/** `GET https://x/y (passthrough, 120 ms)` for the report. */
export const describeUnmocked = (h: UnmockedHit): string =>
  `${h.method} ${h.url} (${h.policy}, ${h.inFlightMs === undefined ? 'still in flight' : `${h.inFlightMs} ms`}${h.startedInside ? '' : ', started before the window'})`;

/**
 * What the in-app interceptor said about served mocks: `ready` when the build reports at all (builds from before this report nothing, so
 * "no mock served" would mean nothing there), and the route keys that answered at least one request.
 */
export function servedMocks(events: readonly LabEvent[]): { ready: boolean; served: Set<string> } {
  const served = new Set<string>();
  let ready = false;
  const prefix = `${MOCK_SERVED} `;
  for (const e of events) {
    if (e.name === MOCK_READY) ready = true;
    else if (e.name.startsWith(prefix)) served.add(e.name.slice(prefix.length));
  }
  return { ready, served };
}

/** Declared mock routes (any accepted form) no request was served from; none when the build does not report. */
export function unservedMocks(events: readonly LabEvent[], declared: readonly string[], canonical: (route: string) => string | undefined): string[] {
  const { ready, served } = servedMocks(events);
  if (!ready) return [];
  return declared.filter((r) => !served.has(canonical(r) ?? r));
}
