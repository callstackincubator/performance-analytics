import { createServer, type Server } from 'node:http';
import { LabIngest, type LabBatch } from './ingest.ts';
import type { LabWireState } from './state.ts';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** No ping for this long after a hold reply means the device went quiet: the hold is running (a burst's pings are ~20 ms apart). */
const QUIET_MS = 120;
/** An idle control poll is answered with a no-op this often (never inside an open window), so dead links surface. */
const CONTROL_KEEPALIVE_MS = 20_000;
/** A control connection counts as alive this long after its last request even while the device re-arms it. */
const CONTROL_ALIVE_MS = 3000;
/** The device caps a hold at 60 s. */
export const MAX_HOLD_MS = 60_000;

/** What the host tells the device over `GET /lab/control` (a long poll the app keeps open). */
export type LabCommand = { id: number; cmd: 'open'; maxMs: number } | { id: number; cmd: 'close' } | { id: number; cmd: 'snapshot'; tag: string } | { id: 0; cmd: 'noop' };
type Responder = (body: string) => void;

export type SinkOptions = {
  /** Host epoch ms with sub-ms resolution; the `th` of a ping reply. Injected in tests. */
  epochNow?: () => number;
  /** Epoch ms of `performance.now() === 0`. */
  origin?: number;
};

/**
 * The host end of the perfkit-sdk lab protocol, one per perf test:
 *   POST /lab/samples  a batch (see LabBatch), answered 204
 *   POST /lab/ping     {} -> { th: host epoch ms, hold?: ms }
 *   GET  /lab/control[?ack=<id>]  long poll -> { id, cmd: 'open', maxMs } | { id, cmd: 'close' } | { id, cmd: 'snapshot', tag } | { id: 0, cmd: 'noop' }
 *
 * Control channel: the app keeps one `GET /lab/control` open (idle, no wake-ups) and re-arms it after every reply; the re-arm
 * carries `ack=<id>` of the command it just applied. `beginControlled()` sends `open` and returns once that ack arrives, so the
 * device is confirmed holding before t0. `endControlled()` sends `close`; the device flushes, pings, and posts a batch with
 * `drain: <id>`, which is what it waits for. Without a control connection (an older SDK) the sticky hold below is used.
 *
 * Sticky hold (fallback): the device only sends while no hold is running, and only hears a hold in a ping reply, so the sink keeps a sticky hold: every
 * reply carries it while it is set, and the device applies it after its ping burst. A perf window is opened by
 * `openWindow()`, which waits for a hold to actually start (hold reply, then the device falls silent) so the measured phase has
 * no network I/O, and the hold running out is the device's flush: `window()` in the session just waits for the samples.
 */
export class LabSink {
  readonly ingest: LabIngest;
  private server?: Server;
  private holdMs = 0;
  private lastPing = -Infinity;
  private lastHoldReply = -Infinity;
  private lastHoldReplyMs = 0;
  private active?: { start: number; end: number };
  private pending?: { respond: Responder; timer?: NodeJS.Timeout };
  private queued?: LabCommand;
  private cmdSeq = 0;
  private acked = 0;
  private drained = 0;
  private lastControl = -Infinity;
  private controlEver = false;
  private controlWaited = false;
  private windowOpen = false;
  private requestCount = 0;
  private readonly listeners = new Set<() => void>();
  private readonly epochNow: () => number;
  private readonly origin: number;

  constructor(opts: SinkOptions = {}) {
    this.origin = opts.origin ?? performance.timeOrigin;
    this.epochNow = opts.epochNow ?? (() => performance.timeOrigin + performance.now());
    this.ingest = new LabIngest(this.origin);
  }

  private hostNow = () => this.epochNow() - this.origin;

  /** Sets the hold sent with every ping reply from now on (0 = none). */
  setHold(ms: number): void {
    this.holdMs = Math.max(0, Math.min(Math.round(ms), MAX_HOLD_MS));
  }

  get hold(): number {
    return this.holdMs;
  }

  /** Handles one request. Pure of sockets so it is testable with recorded bodies. */
  handle(path: string, body: string): { status: number; body?: string } {
    const recv = this.hostNow();
    this.requestCount++;
    if (path.startsWith('/lab/ping')) {
      const reply: { th: number; hold?: number } = { th: this.epochNow() };
      if (this.holdMs > 0) reply.hold = this.holdMs;
      this.lastPing = recv;
      this.ingest.ping(recv);
      if (reply.hold) {
        this.lastHoldReply = recv;
        this.lastHoldReplyMs = reply.hold;
      }
      return { status: 200, body: JSON.stringify(reply) };
    }
    if (path.startsWith('/lab/control')) return { status: 405 };
    if (path.startsWith('/lab/samples')) {
      let batch: LabBatch;
      try {
        batch = JSON.parse(body) as LabBatch;
      } catch {
        return { status: 400 };
      }
      if (batch.v !== 1 && batch.v !== 2) return { status: 400, body: `unsupported lab protocol version ${String(batch.v)}` };
      this.ingest.push(batch, recv);
      if (batch.states?.length) this.notify();
      if (typeof batch.drain === 'number' && batch.drain > this.drained) {
        this.drained = batch.drain;
        this.notify();
      }
      return { status: 204 };
    }
    return { status: 404 };
  }

  private notify(): void {
    for (const l of [...this.listeners]) l();
  }

  /** Resolves true when `done()` holds, false after `timeoutMs`; re-checked on every ack/drain/control event. */
  private until(done: () => boolean, timeoutMs: number): Promise<boolean> {
    if (done()) return Promise.resolve(true);
    return new Promise((resolve) => {
      const finish = (ok: boolean) => { clearTimeout(timer); this.listeners.delete(check); resolve(ok); };
      const check = () => { if (done()) finish(true); };
      const timer = setTimeout(() => finish(false), timeoutMs);
      this.listeners.add(check);
    });
  }

  /** One `GET /lab/control` arrived (`url` carries `ack`); `respond` answers it when there is something to say. */
  control(url: string, respond: Responder): void {
    const recv = this.hostNow();
    this.requestCount++;
    this.ingest.ping(recv); // control traffic is network I/O too: inside (t0, t1) it is a leak
    this.lastControl = recv;
    this.controlEver = true;
    const ack = Number(new URL(url, 'http://lab').searchParams.get('ack'));
    if (Number.isFinite(ack) && ack > this.acked) this.acked = ack;
    if (this.pending) { clearTimeout(this.pending.timer); this.pending.respond(JSON.stringify({ id: 0, cmd: 'noop' })); this.pending = undefined; }
    if (this.queued) {
      const c = this.queued;
      this.queued = undefined;
      respond(JSON.stringify(c));
    } else {
      const p: { respond: Responder; timer?: NodeJS.Timeout } = { respond };
      if (!this.windowOpen) p.timer = setTimeout(() => { if (this.pending === p) { this.pending = undefined; respond(JSON.stringify({ id: 0, cmd: 'noop' })); } }, CONTROL_KEEPALIVE_MS);
      this.pending = p;
    }
    this.notify();
  }

  private lastIo(): number {
    return this.ingest.io[this.ingest.io.length - 1] ?? -Infinity;
  }

  /** True while the app has a control poll open, or re-armed one a moment ago. */
  get controlAlive(): boolean {
    return !!this.pending || this.hostNow() - this.lastControl < CONTROL_ALIVE_MS;
  }

  private send(c: { cmd: 'open'; maxMs: number } | { cmd: 'close' } | { cmd: 'snapshot'; tag: string }): number {
    const cmd = { ...c, id: ++this.cmdSeq } as LabCommand;
    if (this.pending) {
      const p = this.pending;
      this.pending = undefined;
      clearTimeout(p.timer);
      p.respond(JSON.stringify(cmd));
    } else {
      this.queued = cmd;
    }
    return cmd.id;
  }

  /**
   * Opens a window over the control channel: the device buffers (no network I/O) for at most `maxMs`, and this returns once it
   * acknowledged, i.e. before the caller takes t0. False when the app has no control connection (use `openWindow`) or did not
   * acknowledge in `ackTimeoutMs` (the open is then withdrawn).
   */
  async beginControlled(maxMs: number, ackTimeoutMs = 5000): Promise<boolean> {
    if (!this.controlWaited && !this.controlEver) {
      this.controlWaited = true;
      await this.until(() => this.controlEver, 1500); // the app connects right after its first samples
    }
    this.controlWaited = true;
    if (!this.controlAlive) return false;
    this.holdMs = 0; // a sticky hold would also arm a device hold after the close
    this.windowOpen = true;
    const id = this.send({ cmd: 'open', maxMs: Math.round(Math.min(maxMs, MAX_HOLD_MS)) });
    if (await this.until(() => this.acked >= id, ackTimeoutMs)) {
      // a batch the app posted just before the open can still be on the wire: let the link go quiet before t0
      const settleUntil = this.hostNow() + 1000;
      while (this.hostNow() - this.lastIo() < QUIET_MS && this.hostNow() < settleUntil) await sleep(20);
      return true;
    }
    this.windowOpen = false;
    this.send({ cmd: 'close' });
    return false;
  }

  /** Closes the window opened by `beginControlled` and waits for the device's flush, pings and results (the drain). */
  async endControlled(timeoutMs = 5000): Promise<boolean> {
    const id = this.send({ cmd: 'close' });
    this.windowOpen = false;
    return this.until(() => this.drained >= id, timeoutMs);
  }

  /**
   * Asks the app for its device state (thermal, Low Power Mode, battery, brightness, memory, network, Reduce Motion, idle timer) and
   * waits for the answer. Only between windows: the app collects it on its main thread. Undefined when the app has no control
   * connection (an SDK without `snapshot`) or does not answer within `timeoutMs`.
   */
  async snapshot(tag: string, timeoutMs = 5000): Promise<LabWireState | undefined> {
    if (!this.controlWaited && !this.controlEver) {
      this.controlWaited = true;
      await this.until(() => this.controlEver, 1500);
    }
    this.controlWaited = true;
    if (!this.controlAlive || this.windowOpen) return undefined;
    const id = this.send({ cmd: 'snapshot', tag });
    await this.until(() => this.ingest.stateFor(id) !== undefined, timeoutMs);
    return this.ingest.stateFor(id);
  }

  /** Starts listening on all interfaces (the phone reaches the Mac over Wi-Fi); `port` 0 picks a free one. */
  async listen(port = 0): Promise<number> {
    this.server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        if (req.method === 'GET' && (req.url ?? '').startsWith('/lab/control')) {
          let done = false;
          res.on('close', () => { if (!done && this.pending?.respond === answer) { clearTimeout(this.pending.timer); this.pending = undefined; } });
          const answer: Responder = (b) => { done = true; res.writeHead(200, { 'content-type': 'application/json' }); res.end(b); };
          this.control(req.url!, answer);
          return;
        }
        const r = this.handle(req.url ?? '', Buffer.concat(chunks).toString('utf8'));
        res.writeHead(r.status, r.body ? { 'content-type': 'application/json' } : {});
        res.end(r.body);
      });
    });
    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(port, '0.0.0.0', resolve);
    });
    const addr = this.server.address();
    return typeof addr === 'object' && addr ? addr.port : port;
  }

  /** Requests of any kind the sink has served: nonzero means the app reached it (the SDK runs and the network path works), zero means nothing got through. */
  get requests(): number {
    return this.requestCount;
  }

  /** Resolves with the host time the first sample has arrived; rejects after `timeoutMs`. */
  async waitForSamples(timeoutMs: number, signal?: AbortSignal): Promise<void> {
    const until = this.hostNow() + timeoutMs;
    while (this.ingest.sampleCount === 0) {
      if (signal?.aborted) throw new Error('wait aborted');
      if (this.hostNow() > until) throw new Error(`no lab samples arrived within ${Math.round(timeoutMs / 1000)} s`);
      await sleep(50);
    }
  }

  /**
   * Makes sure a hold covering at least `needMs` from now is running, and returns when it ends (host ms). Reuses the running hold
   * when it has that much left; otherwise waits for the device's next burst, whose pings carry the hold.
   */
  async openWindow(needMs: number, timeoutMs = this.holdMs + 15_000): Promise<{ start: number; end: number }> {
    if (this.holdMs <= 0) throw new Error('openWindow: no hold set (setHold first)');
    const now = this.hostNow();
    if (this.active && this.active.end - now >= needMs) return this.active;
    const since = now;
    const until = now + timeoutMs;
    for (;;) {
      const t = this.hostNow();
      if (this.lastHoldReply > since && t - this.lastPing >= QUIET_MS) {
        this.active = { start: this.lastHoldReply, end: this.lastHoldReply + this.lastHoldReplyMs };
        return this.active;
      }
      if (t > until) throw new Error(`the app did not start a lab hold within ${Math.round(timeoutMs / 1000)} s (is it still running and on the same network as this Mac?)`);
      await sleep(20);
    }
  }

  /** True when the device did network I/O strictly inside (t0, t1): the hold did not cover the measured phase. */
  ioDuring(t0: number, t1: number): boolean {
    return this.ingest.io.some((t) => t > t0 && t < t1);
  }

  async close(): Promise<void> {
    const cb = this.ingest.clockBound();
    if (cb && this.server && process.env.PERFKIT_LAB_STATS) console.error(`perfkit lab clock: best-of-burst asymmetry bound median ±${cb.median.toFixed(1)} ms, max ±${cb.max.toFixed(1)} ms over ${cb.n} bursts`);
    this.holdMs = 0;
    if (this.pending) { clearTimeout(this.pending.timer); this.pending.respond(JSON.stringify({ id: 0, cmd: 'noop' })); this.pending = undefined; }
    const s = this.server;
    this.server = undefined;
    if (s) await new Promise<void>((r) => { s.close(() => r()); s.closeAllConnections?.(); });
  }
}
