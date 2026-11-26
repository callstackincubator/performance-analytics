export type CpuReading = {
  timestampUs: bigint;
  intervalUs: number;
  cpuPercent: number | null;
  memoryBytes: number;
  threads: Array<{ id: string; name: string; cpuPercent: number | null }>;
};

const TICKS = /^\d{1,20}$/;
export type AndroidReady = { type: "ready"; pid: number; collectorPid: number; clockTicks: number; processStart: string };
export type AndroidSample = {
  type: "sample"; timestampUs: string; processStart: string; processTicks: string; collectorCpuUs: string; memoryBytes: number; anonBytes: number;
  threads: Array<{ tid: number; start: string; ticks: string; name: string }>;
};

type Obj = Record<string, unknown>;
const object = (v: unknown, what: string): Obj => {
  if (v === null || typeof v !== "object" || Array.isArray(v)) throw new Error(`Invalid Android ${what}.`);
  return v as Obj;
};
const ticks = (v: unknown, what: string): string => {
  if (typeof v !== "string" || !TICKS.test(v)) throw new Error(`Invalid Android ${what}.`);
  return v;
};
const int = (v: unknown, what: string, min: number, max: number): number => {
  if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) throw new Error(`Invalid Android ${what}.`);
  return v;
};

export function parseAndroidReady(json: unknown): AndroidReady {
  const o = object(json, "ready record");
  if (o.type !== "ready") throw new Error("Invalid Android ready record.");
  return {
    type: "ready", pid: int(o.pid, "pid", 1, Number.MAX_SAFE_INTEGER), collectorPid: int(o.collectorPid, "collector pid", 1, Number.MAX_SAFE_INTEGER),
    clockTicks: int(o.clockTicks, "clock rate", 1, 1_000_000), processStart: ticks(o.processStart, "process start"),
  };
}

export function parseAndroidSample(json: unknown): AndroidSample {
  const o = object(json, "sample");
  if (o.type !== "sample") throw new Error("Invalid Android sample.");
  if (!Array.isArray(o.threads) || o.threads.length > 4096) throw new Error("Invalid Android thread list.");
  return {
    type: "sample", timestampUs: ticks(o.timestampUs, "timestamp"), processStart: ticks(o.processStart, "process start"),
    processTicks: ticks(o.processTicks, "process ticks"), collectorCpuUs: ticks(o.collectorCpuUs, "collector time"),
    memoryBytes: int(o.memoryBytes, "memory", 0, Number.MAX_SAFE_INTEGER),
    anonBytes: int(o.anonBytes, "anonymous memory", 0, Number.MAX_SAFE_INTEGER),
    threads: o.threads.map((t) => {
      const th = object(t, "thread");
      if (typeof th.name !== "string" || th.name.length > 256) throw new Error("Invalid Android thread name.");
      return { tid: int(th.tid, "thread id", 1, Number.MAX_SAFE_INTEGER), start: ticks(th.start, "thread start"), ticks: ticks(th.ticks, "thread ticks"), name: th.name };
    }),
  };
}

export class AndroidCpuSampler {
  private previous?: AndroidSample;
  private readonly clockTicks: number;
  private readonly processStart: string;
  constructor(clockTicks: number, processStart: string) { this.clockTicks = clockTicks; this.processStart = processStart; }

  /** Cumulative process CPU time (µs) of a sample; the counter reduce.ts differences. */
  cumulativeCpuUs(profile: AndroidSample): number {
    return Number(BigInt(profile.processTicks) * 1_000_000n / BigInt(this.clockTicks));
  }

  sample(profile: AndroidSample): CpuReading {
    if (profile.processStart !== this.processStart) throw new Error("The Android app process restarted. Reconnect CPU monitoring.");
    const timestampUs = BigInt(profile.timestampUs);
    const previous = this.previous;
    const earlierTimestamp = previous ? BigInt(previous.timestampUs) : timestampUs;
    const delta = timestampUs - earlierTimestamp;
    const valid = delta > 0n && delta <= 10000000n;
    const intervalUs = valid ? Number(delta) : 0;
    const percentage = (current: string, earlier: string): number | null => {
      const difference = BigInt(current) - BigInt(earlier);
      if (valid === false || difference < 0n) return null;
      return Number(difference) * 100000000 / this.clockTicks / intervalUs;
    };
    const earlierThreads = new Map<string, string>();
    if (previous && valid) {
      for (const thread of previous.threads) earlierThreads.set(`${thread.tid}-${thread.start}`, thread.ticks);
    }
    const ids = new Set<string>();
    const threads = profile.threads.map(thread => {
      const id = `${thread.tid}-${thread.start}`;
      if (ids.has(id)) throw new Error("Duplicate Android CPU thread counter.");
      ids.add(id);
      const earlier = earlierThreads.get(id);
      const cpuPercent = earlier === undefined ? null : percentage(thread.ticks, earlier);
      return { id, name: thread.name, cpuPercent };
    });
    const cpuPercent = previous ? percentage(profile.processTicks, previous.processTicks) : null;
    this.previous = profile;
    // perfkit-cli reports Android memory as anonymous RSS (heap, native, bitmaps): resident file pages are OS cache and noisy.
    return { timestampUs, intervalUs, cpuPercent, memoryBytes: profile.anonBytes, threads };
  }
}
