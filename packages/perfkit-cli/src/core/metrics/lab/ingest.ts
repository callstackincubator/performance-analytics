import type { CpuSample } from '../types.ts';
import type { LabWireState } from './state.ts';

/** One entry of `samples` in a `POST /lab/samples` body (perfkit-sdk lab mode, protocol v1 and v2). */
/** Android adds `cpuTicks` (the raw cumulative counter; the batch's `clkTck` converts it, and wins over `cpuMs`); `memBytes` is RssAnon + VmSwap there. */
export type LabWireSample = { seq: number; tm: number; cpuMs?: number; cpuTicks?: number; memBytes?: number };
/**
 * One entry of `events` (protocol v2): something that happened in the app. `tm` is when (device monotonic ms, the clock of the
 * samples; a measure's end). `kind` is `native` (SDK-owned: `app.launchStart`, `app.fcp`), or `mark` / `measure` (the app's own
 * `performance.mark` / `performance.measure`, `start` and `dur` being the entry's own). Events ride the sample batches, so they are
 * buffered during a window like samples.
 */
export type LabWireEvent = { name: string; kind?: string; tm: number; start?: number; dur?: number; detail?: Record<string, string> };
/** An event placed on the host timeline: `at` is its host `performance.now()` time (for window membership), `tm` its device time (for durations, which never need the clock map). */
export type LabEvent = { name: string; kind: string; tm: number; at: number; start?: number; dur?: number; detail?: Record<string, string>; epoch: number };
/** A ping the device made: `t0`/`t1` device monotonic ms around the request, `th` the host epoch ms in the reply. */
export type LabWirePing = { t0: number; t1: number; th: number };
export type LabBatch = { v?: number; /** Android: clock ticks per second of `cpuTicks` */ clkTck?: number; /** Android: mean cost (µs) of one sample's /proc reads in this batch (the observer cost) */ readUs?: number; samples?: LabWireSample[]; events?: LabWireEvent[]; pings?: LabWirePing[]; clock?: LabWirePing & { rtt?: number; n?: number }; /** device state answering a `snapshot` command */ states?: LabWireState[]; /** `ProcessInfo.thermalState` (0..3) when the batch was built */ thermal?: number; sendTm?: number; held?: boolean; /** id of the control `close` this batch completes */ drain?: number };

/** Offset (host epoch ms minus device mid-point) of the ping the best clock estimate comes from. */
type ClockPoint = { mid: number; offset: number; rtt: number };

/**
 * Device monotonic time -> host time. Each ping gives offset = th - (t0 + t1) / 2, wrong by at most rtt / 2, so a sample takes the
 * offset of the lowest-RTT ping within `reachMs` of it (the burst of 10 pings after the window it belongs to; drift is ~2 ms/min,
 * so a ping seconds away is still better than a near one with a slow round trip). With none in reach, the nearest ping.
 */
export class ClockMap {
  private points: ClockPoint[] = [];
  /** `origin` is the epoch ms of the host's `performance.now() === 0`; results are on the `performance.now()` timeline. */
  private origin: number;
  private reachMs: number;
  constructor(origin: number = performance.timeOrigin, reachMs = 10_000) {
    this.origin = origin;
    this.reachMs = reachMs;
  }

  add(p: LabWirePing): void {
    if (![p.t0, p.t1, p.th].every(Number.isFinite) || p.t1 < p.t0) return;
    const mid = (p.t0 + p.t1) / 2;
    this.points.push({ mid, offset: p.th - mid, rtt: p.t1 - p.t0 });
  }

  get size(): number {
    return this.points.length;
  }

  /** Host `performance.now()` time of device time `tm`, or undefined before any ping. */
  toHost(tm: number): number | undefined {
    let best: ClockPoint | undefined;
    let nearest: ClockPoint | undefined;
    for (const p of this.points) {
      const d = Math.abs(p.mid - tm);
      if (!nearest || d < Math.abs(nearest.mid - tm)) nearest = p;
      if (d <= this.reachMs && (!best || p.rtt < best.rtt)) best = p;
    }
    const p = best ?? nearest;
    return p ? tm + p.offset - this.origin : undefined;
  }
}

type Raw = { tm: number; cpuMs: number; memBytes: number; epoch: number };

/**
 * Turns the device's lab batches into the `CpuSample`s `reduce()` already consumes: `deviceUs` from the device `tm`, `cpuTimeUs`
 * from the cumulative `cpuMs`, `memoryBytes` from `phys_footprint`, and `at` the sample's own host time (not its arrival).
 * `epoch` changes when `seq` or `tm` goes backwards (the app relaunched, a new lab session), so counters of two processes are
 * never subtracted. A sample lacking either field is dropped: there is no honest value to put in its place.
 */
export class LabIngest {
  readonly clock: ClockMap;
  private raw: Raw[] = [];
  private rawEvents: (LabWireEvent & { epoch: number })[] = [];
  private epoch = 1;
  private rawStates: LabWireState[] = [];
  private thermalNow?: { value: number; at: number };
  private lastSeq = 0;
  /** Android batches: `clkTck` and the latest `readUs` the app reported. */
  clkTck?: number;
  lastReadUs?: number;
  private lastTm = -Infinity;
  /** Host times (`performance.now()` ms) at which the device did network I/O (a sample batch or a ping). */
  readonly io: number[] = [];
  private clockRtts: number[] = [];

  /** Median and max of the best-of-burst RTT / 2 over all bursts: the clock offset's worst-case asymmetry error (ms). */
  clockBound(): { median: number; max: number; n: number } | undefined {
    if (!this.clockRtts.length) return undefined;
    const b = this.clockRtts.map((r) => r / 2).sort((x, y) => x - y);
    return { median: b[Math.floor(b.length / 2)], max: b[b.length - 1], n: b.length };
  }

  constructor(origin: number = performance.timeOrigin, reachMs?: number) {
    this.clock = new ClockMap(origin, reachMs);
  }

  /** `recv` is the host `performance.now()` at which the request arrived. */
  push(batch: LabBatch, recv: number): void {
    this.io.push(recv);
    if (typeof batch.thermal === 'number' && Number.isFinite(batch.thermal)) this.thermalNow = { value: batch.thermal, at: recv };
    for (const st of batch.states ?? []) if (st && Number.isFinite(st.id) && Number.isFinite(st.tm)) this.rawStates.push(st);
    if (Number.isFinite(batch.clkTck)) this.clkTck = batch.clkTck;
    if (Number.isFinite(batch.readUs)) this.lastReadUs = batch.readUs;
    for (const p of batch.pings ?? []) this.clock.add(p);
    if (batch.clock) {
      this.clock.add(batch.clock);
      if (Number.isFinite(batch.clock.rtt)) this.clockRtts.push(batch.clock.rtt!);
    }
    for (const s of batch.samples ?? []) {
      if (!Number.isFinite(s.seq) || !Number.isFinite(s.tm)) continue;
      if (s.seq <= this.lastSeq || s.tm < this.lastTm) this.epoch++;
      this.lastSeq = s.seq;
      this.lastTm = s.tm;
      // Android sends the raw tick counter: convert with the batch's `clkTck` (ms precision is kept); iOS sends `cpuMs`
      const cpuMs = typeof s.cpuTicks === 'number' && batch.clkTck! > 0 ? (s.cpuTicks * 1000) / batch.clkTck! : s.cpuMs;
      if (typeof cpuMs === 'number' && typeof s.memBytes === 'number') this.raw.push({ tm: s.tm, cpuMs, memBytes: s.memBytes, epoch: this.epoch });
    }
    // after the samples, so an event of a relaunched app (whose batch also restarts `seq`) lands in the new epoch
    for (const e of batch.events ?? []) {
      if (typeof e?.name !== 'string' || !e.name || !Number.isFinite(e.tm)) continue;
      this.rawEvents.push({ ...e, epoch: this.epoch });
    }
  }

  /** Records a ping the sink answered (the device reports it again in a later batch; the duplicate is harmless). */
  ping(recv: number): void {
    this.io.push(recv);
  }

  get sampleCount(): number {
    return this.raw.length;
  }

  /** Host time of the newest sample, or undefined without samples or a clock point. */
  lastSampleAt(): number | undefined {
    const r = this.raw[this.raw.length - 1];
    return r ? this.clock.toHost(r.tm) : undefined;
  }

  /** Newest thermal reading (raw 0..3) and the host `performance.now()` it arrived at; undefined before any batch carried one. */
  latestThermal(): { value: number; at: number } | undefined {
    return this.thermalNow;
  }

  /** The device state that answered `snapshot` command `id`. */
  stateFor(id: number): LabWireState | undefined {
    return this.rawStates.find((s) => s.id === id);
  }

  /** Every state the device sent, oldest first. */
  states(): LabWireState[] {
    return [...this.rawStates].sort((a, b) => a.tm - b.tm);
  }

  get eventCount(): number {
    return this.rawEvents.length;
  }

  /** Every event so far on the host timeline, oldest first by device time. Re-mapped with every clock point known now, like `cpuSamples()`. */
  events(): LabEvent[] {
    const out: LabEvent[] = [];
    for (const e of this.rawEvents) {
      const at = this.clock.toHost(e.tm);
      if (at === undefined) continue;
      out.push({ name: e.name, kind: e.kind ?? 'mark', tm: e.tm, at, ...(e.start !== undefined ? { start: e.start } : {}), ...(e.dur !== undefined ? { dur: e.dur } : {}), ...(e.detail ? { detail: e.detail } : {}), epoch: e.epoch });
    }
    return out.sort((a, b) => a.tm - b.tm);
  }

  /** All samples so far on the host timeline, re-mapped with every clock point known now (a later window's pings refine earlier samples). */
  cpuSamples(): CpuSample[] {
    const out: CpuSample[] = [];
    for (const r of this.raw) {
      const at = this.clock.toHost(r.tm);
      if (at === undefined) continue;
      out.push({ at, deviceUs: r.tm * 1000, cpuTimeUs: r.cpuMs * 1000, memoryBytes: r.memBytes, epoch: r.epoch });
    }
    return out;
  }
}
