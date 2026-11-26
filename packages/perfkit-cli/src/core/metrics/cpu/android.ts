import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { androidCommand, helperEnv, nativePath } from "../native.ts";
import { errorMessage, type Monitor } from "../types.ts";
import { AndroidCpuSampler, parseAndroidReady, parseAndroidSample } from "./android-counters.ts";
import type { AndroidSample } from "./android-counters.ts";

/** How often the on-device helper reads /proc. mobile-dev's own default is 1000. */
export const ANDROID_SAMPLE_INTERVAL_MS = 100;

const execute = promisify(execFile);
const ABIS = ["arm64-v8a", "armeabi-v7a", "x86", "x86_64"] as const;
type Abi = (typeof ABIS)[number];
export type AndroidCpuReading = { deviceUs: number; cpuTimeUs: number; memoryBytes: number };
type Options = { deviceId: string; pid: number; signal: AbortSignal; onSample: (sample: AndroidCpuReading) => void };
type Command = (adb: string, args: string[], signal?: AbortSignal) => Promise<string>;
const command: Command = async (adb, args, signal) => (await execute(adb, args, { signal, timeout: 10000, maxBuffer: 1024 * 1024 })).stdout;

/** Reads the helper for one ABI from native/android-cpu and checks it against release.json. */
export async function loadAndroidBinary(abi: Abi, root = nativePath("android-cpu/")): Promise<{ bytes: Buffer; sha256: string }> {
  const release: unknown = JSON.parse(await readFile(join(root, "release.json"), "utf8"));
  const expected = (release as { binaries?: Record<string, { sha256?: string }> }).binaries?.[abi]?.sha256;
  if (typeof expected !== "string" || !/^[a-f0-9]{64}$/.test(expected)) throw new Error(`The bundled Android CPU collector has no manifest entry for ${abi}.`);
  const bytes = await readFile(join(root, abi, "mobile-dev-cpu"));
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  if (sha256 !== expected) throw new Error(`The bundled Android CPU collector failed its integrity check for ${abi}.`);
  return { bytes, sha256 };
}

export async function deployAndroidCollector(adb: string, deviceId: string, signal: AbortSignal, run: Command = command): Promise<string> {
  signal.throwIfAborted();
  const abiText = (await run(adb, ["-s", deviceId, "shell", "getprop", "ro.product.cpu.abi"], signal)).trim();
  const abi = ABIS.find((a) => a === abiText);
  if (!abi) throw new Error(`Unsupported Android ABI '${abiText}' for the CPU collector.`);
  const binary = await loadAndroidBinary(abi);
  const remote = `/data/local/tmp/mobile-dev-cpu-${binary.sha256}`;
  const temporary = `${remote}-${randomBytes(8).toString("hex")}`;
  const directory = await mkdtemp(join(tmpdir(), "mobile-dev-cpu-"));
  const localPath = join(directory, "mobile-dev-cpu");
  try {
    await writeFile(localPath, binary.bytes, { mode: 0o600 });
    signal.throwIfAborted();
    await run(adb, ["-s", deviceId, "push", localPath, temporary], signal);
    // Atomic replacement also lets another run execute the same binary.
    await run(adb, ["-s", deviceId, "shell", `chmod 700 ${temporary} && mv ${temporary} ${remote}`], signal);
  } catch (error) {
    await run(adb, ["-s", deviceId, "shell", "rm", "-f", temporary]).catch(() => {});
    throw error;
  } finally { await rm(directory, { recursive: true, force: true }); }
  return remote;
}

export async function startAndroidCpuMonitor(options: Options,
  dependencies: { adb: string; deploy: (adb: string, deviceId: string, signal: AbortSignal) => Promise<string>; spawn: typeof spawn } =
    { adb: "adb", deploy: deployAndroidCollector, spawn }): Promise<Monitor> {
  options.signal.throwIfAborted();
  const adb = dependencies.adb;
  const remote = await dependencies.deploy(adb, options.deviceId, options.signal);
  options.signal.throwIfAborted();
  const child = dependencies.spawn(adb, ["-s", options.deviceId, "shell", "-T", androidCommand(remote, [String(options.pid), String(ANDROID_SAMPLE_INTERVAL_MS)])], {
    stdio: ["pipe", "pipe", "pipe"], shell: false, env: helperEnv(),
  });
  let finish!: (error: Error) => void;
  const closed = new Promise<Error>((resolve) => { finish = resolve; });
  let accept!: () => void;
  const ready = new Promise<void>((resolve) => { accept = resolve; });
  let exited!: () => void;
  const exit = new Promise<void>((resolve) => { exited = resolve; });
  let sampler: AndroidCpuSampler | undefined;
  let stopping: Promise<void> | undefined;
  let diagnostics = "";
  let pending = "";
  const decoder = new StringDecoder("utf8");
  let watchdog: NodeJS.Timeout;
  const deadline = () => {
    clearTimeout(watchdog);
    watchdog = setTimeout(() => fail(new Error("The Android CPU collector stopped responding. Reconnect the device.")), 10000);
    watchdog.unref();
  };
  const stop = (): Promise<void> => {
    if (stopping) return stopping;
    stopping = (async () => {
      clearTimeout(watchdog);
      options.signal.removeEventListener("abort", abort);
      child.stdin?.end("stop\n");
      const kill = setTimeout(() => child.kill("SIGKILL"), 1500);
      kill.unref();
      try { await exit; } finally { clearTimeout(kill); }
    })();
    return stopping;
  };
  const fail = (error: Error) => { finish(error); void stop(); };
  const abort = () => fail(new Error("Android CPU monitoring was cancelled."));
  child.stdin?.on("error", error => { if (stopping === undefined) fail(error); });
  child.once("error", error => { exited(); fail(error); });
  child.once("close", (code, signal) => {
    exited();
    clearTimeout(watchdog);
    options.signal.removeEventListener("abort", abort);
    finish(new Error(diagnostics.trim() || `Android CPU collector exited (${code ?? signal}). The app may have stopped.`));
  });
  child.stderr?.on("data", (chunk: Buffer) => { diagnostics = (diagnostics + chunk.toString("utf8")).slice(-4096); });
  child.stdout?.on("data", (chunk: Buffer) => {
    if (stopping) return;
    pending += decoder.write(chunk);
    if (pending.length > 1024 * 1024) { fail(new Error("Oversized Android CPU sample.")); return; }
    let newline: number;
    while ((newline = pending.indexOf("\n")) >= 0) {
      const line = pending.slice(0, newline);
      pending = pending.slice(newline + 1);
      try {
        const json: unknown = JSON.parse(line);
        if (sampler === undefined) {
          const header = parseAndroidReady(json);
          if (header.pid !== options.pid) throw new Error("The Android collector selected the wrong process.");
          sampler = new AndroidCpuSampler(header.clockTicks, header.processStart);
          accept();
        } else {
          const profile: AndroidSample = parseAndroidSample(json);
          const reading = sampler.sample(profile);
          options.onSample({ deviceUs: Number(reading.timestampUs), cpuTimeUs: sampler.cumulativeCpuUs(profile), memoryBytes: reading.memoryBytes });
        }
        deadline();
      } catch (error) { fail(new Error(`Invalid Android CPU stream: ${errorMessage(error)}`)); return; }
    }
  });
  options.signal.addEventListener("abort", abort, { once: true });
  deadline();
  if (options.signal.aborted) abort();
  const result = await Promise.race([ready, closed]);
  if (result instanceof Error) { await stop(); throw result; }
  return { closed, stop };
}
