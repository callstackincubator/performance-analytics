import { GdbConnection } from "./gdb.ts";
import { openSimulatorDebugserver } from "./simulator.ts";
import { parseCpuCounters, processTime } from "./counters.ts";
import type { Monitor } from "../types.ts";
import { debugAttach } from "../debug.ts";

/**
 * How often debugserver pushes a profile sample. Keep it a whole number of seconds: measured on a simulator, debugserver
 * reads the sub-second part of interval_usec as nanoseconds, so 100 ms (100000) produced ~5,500 samples/s and ~20% of a host core.
 */
export const IOS_SAMPLE_INTERVAL_MS = 1000;
const PROFILE_INTERVAL_US = IOS_SAMPLE_INTERVAL_MS * 1000;

/** `E96;<hex>` carries debugserver's reason once QEnableErrorStrings is on; a bare `E96` has none. */
export function describeErrorReply(reply: string): string {
  const match = /^(E[0-9a-f]{2});([0-9a-f]+)$/i.exec(reply);
  if (!match) return reply.slice(0, 120);
  const text = Buffer.from(match[2], "hex").toString("utf8").replace(/[^\x20-\x7e]/g, "?");
  return `${match[1]}: ${text}`.slice(0, 200);
}

function profilingCommand(enabled: boolean): string {
  const value = enabled ? 1 : 0;
  return `QSetEnableAsyncProfiling;enable:${value};interval_usec:${PROFILE_INTERVAL_US};scan_type:0x4e;`;
}

function profilingSignalResume(packet: string): string | null {
  // Darwin SIGPROF is 27 (0x1b). Hermes waits for its handler each sample, so suppressing it deadlocks JS.
  if (!/^[TS]1b/i.test(packet)) return null;
  const thread = /(?:^T1b|;)thread:([0-9a-f]+)(?:;|$)/i.exec(packet);
  if (!thread) throw new Error("Debugserver reported SIGPROF without its target thread.");
  // Deliver only to the interrupted thread. Keep the 64-bit thread ID in hex.
  return `vCont;C1b:${thread[1]};c`;
}

export async function startIosCpuMonitor(options: {
  pid: number;
  signal: AbortSignal;
  onSample: (sample: { deviceUs: number; cpuTimeUs: number; memoryBytes: number }) => void;
}, openTransport = openSimulatorDebugserver): Promise<Monitor> {
  if (!Number.isSafeInteger(options.pid) || options.pid <= 0) throw new Error("The selected iOS app is not running.");
  const transport = await openTransport(options.signal);
  let debuggerConnection: GdbConnection | undefined;
  let attached = false;
  let running = false;
  let stopping: Promise<void> | undefined;
  let end!: (error: Error) => void;
  const closed = new Promise<Error>((resolve) => { end = resolve; });

  const stop = (): Promise<void> => {
    if (stopping) return stopping;
    stopping = (async () => {
      try {
        if (debuggerConnection && attached) {
          do {
            while (running) {
              const response = await debuggerConnection.interrupt();
              const resume = profilingSignalResume(response);
              if (resume) {
                // SIGPROF can race our interrupt. Deliver it before interrupting
                // again; detaching at this stop would discard Hermes's sample.
                debuggerConnection.send(resume);
                continue;
              }
              if (!/^[TS]/.test(response)) throw new Error("Unexpected stop response during CPU monitor detach.");
              running = false;
            }
            const disable = profilingCommand(false);
            await debuggerConnection.expectOK(disable);
            // A queued signal may have resumed the app while awaiting OK.
          } while (running);
          debugAttach("detach sent (D)");
          await debuggerConnection.expectOK("D");
          debugAttach("detach acked");
          attached = false;
        }
      } finally {
        debuggerConnection?.close();
        await transport.close();
      }
    })();
    return stopping;
  };

  try {
    const gdb = new GdbConnection(transport.socket);
    debuggerConnection = gdb;
    void gdb.closed.then((error) => { end(error); });
    void transport.exited.then(() => {
      if (stopping) return;
      gdb.close();
      const error = new Error("The iOS CPU monitor connection closed.");
      end(error);
    });
    gdb.onStop = (packet) => {
      const resume = profilingSignalResume(packet);
      if (resume) {
        running = true;
        gdb.send(resume);
        return;
      }
      running = false;
      attached = /^[TS]/.test(packet);
      const error = new Error("The app stopped or exited. CPU monitoring ended.");
      end(error);
      void stop().catch(() => {});
    };
    let firstSample!: () => void;
    const ready = new Promise<void>((resolve) => { firstSample = resolve; });
    gdb.onProfile = (profile) => {
      const counters = parseCpuCounters(profile);
      // Cumulative task + live-thread CPU time; reduce.ts differences it across the samples that bracket a window.
      options.onSample({ deviceUs: Number(counters.timestampUs), cpuTimeUs: Number(processTime(counters)), memoryBytes: counters.memoryBytes });
      firstSample();
    };
    await gdb.initialize();
    const hexPid = options.pid.toString(16);
    // Best effort: with error strings on, a failed attach says why (E96;<hex>) instead of a bare code.
    await gdb.request("QEnableErrorStrings").catch(() => "");
    debugAttach("vAttach sent", options.pid);
    const result = await gdb.request(`vAttach;${hexPid}`, 10000);
    debugAttach("vAttach reply", result.slice(0, 80));
    if (!/^[TS]/.test(result)) {
      throw new Error(`Could not attach to the app (pid ${options.pid}, debugserver replied '${describeErrorReply(result)}'). Use a development-signed build with get-task-allow, and detach Xcode/LLDB first.`);
    }
    attached = true;
    options.signal.throwIfAborted();
    const enable = profilingCommand(true);
    await gdb.expectOK(enable);
    // An app already profiling at attach time can stop on SIGPROF instead of
    // the attach signal. Its first resume must preserve that sample as well.
    const resume = profilingSignalResume(result) ?? "c";
    running = true;
    gdb.send(resume);
    let startupTimer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      startupTimer = setTimeout(() => {
        const error = new Error("This iOS debugserver did not produce live per-thread CPU counters.");
        reject(error);
      }, 5000);
    });
    const disconnected = closed.then((error) => { throw error; });
    try { await Promise.race([ready, timeout, disconnected]); }
    finally { clearTimeout(startupTimer); }
    options.signal.throwIfAborted();
    return { stop, closed };
  } catch (error) {
    try { await stop(); } catch { /* The pre-attach detach-on-error setting also protects a dropped connection. */ }
    throw error;
  }
}
