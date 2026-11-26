import { createServer, type Server } from 'node:http';
import { LabIngest, type LabBatch } from './ingest.ts';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** No ping for this long after a hold reply means the device went quiet: the hold is running (a burst's pings are ~20 ms apart). */
const QUIET_MS = 120;
/** The device caps a hold at 60 s. */
export const MAX_HOLD_MS = 60_000;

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
 *
 * The device only sends while no hold is running, and only hears a hold in a ping reply, so the sink keeps a sticky hold: every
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
    if (path.startsWith('/lab/samples')) {
      let batch: LabBatch;
      try {
        batch = JSON.parse(body) as LabBatch;
      } catch {
        return { status: 400 };
      }
      if (batch.v !== 1) return { status: 400, body: `unsupported lab protocol version ${String(batch.v)}` };
      this.ingest.push(batch, recv);
      return { status: 204 };
    }
    return { status: 404 };
  }

  /** Starts listening on all interfaces (the phone reaches the Mac over Wi-Fi); `port` 0 picks a free one. */
  async listen(port = 0): Promise<number> {
    this.server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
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

  /** Resolves with the host time the first sample has arrived; rejects after `timeoutMs`. */
  async waitForSamples(timeoutMs: number): Promise<void> {
    const until = this.hostNow() + timeoutMs;
    while (this.ingest.sampleCount === 0) {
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
    this.holdMs = 0;
    const s = this.server;
    this.server = undefined;
    if (s) await new Promise<void>((r) => { s.close(() => r()); s.closeAllConnections?.(); });
  }
}
