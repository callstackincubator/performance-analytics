import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { androidCommand, nativePath } from "../native.ts";
import { collectorProcess } from "../spawn.ts";
import type { Monitor } from "../types.ts";
import { FrameTimeline } from "./frame-timeline.ts";
import type { FrameReading } from "./frame-timeline.ts";

const execute = promisify(execFile);
const ABIS = ["arm64-v8a", "armeabi-v7a", "x86", "x86_64"] as const;

export async function deployFpsHelper(adb: string, deviceId: string, signal: AbortSignal, root = nativePath("android-fps/")) {
  const settings = { signal, timeout: 10000, maxBuffer: 1024 * 1024 };
  const prefix = ["-s", deviceId];
  const name = (await execute(adb, [...prefix, "shell", "getprop", "ro.product.cpu.abi"], settings)).stdout.trim();
  const abi = ABIS.find((a) => a === name);
  if (!abi) throw new Error(`Unsupported Android ABI '${name}' for the FPS helper.`);
  const release: unknown = JSON.parse(await readFile(join(root, "release.json"), "utf8"));
  const expected = (release as { binaries?: Record<string, { sha256?: string }> }).binaries?.[abi]?.sha256;
  const bytes = await readFile(join(root, abi, "mobile-dev-fps"));
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  if (typeof expected !== "string" || sha256 !== expected) throw new Error("The bundled Android FPS helper failed its integrity check.");
  const remote = `/data/local/tmp/mobile-dev-fps-${sha256}`;
  const temporary = `${remote}-${randomBytes(8).toString("hex")}`;
  const directory = await mkdtemp(join(tmpdir(), "mobile-dev-fps-"));
  const local = join(directory, "mobile-dev-fps");
  try {
    await writeFile(local, bytes);
    await execute(adb, [...prefix, "push", local, temporary], settings);
    await execute(adb, [...prefix, "shell", `chmod 700 ${temporary} && mv ${temporary} ${remote}`], settings);
  } catch (error) {
    await execute(adb, [...prefix, "shell", "rm", "-f", temporary], { timeout: 3000 }).catch(() => {});
    throw error;
  } finally { await rm(directory, { recursive: true, force: true }); }
  return remote;
}

/** Device-wide display FPS from Perfetto's FrameTimeline (Android 12+, physical or emulator; the session only starts it on a device). */
export async function startAndroidFps(options: { deviceId: string; signal: AbortSignal; onSample: (reading: FrameReading) => void }, adb = "adb"): Promise<Monitor> {
  const prefix = ["-s", options.deviceId];
  const settings = { timeout: 5000, maxBuffer: 1024 * 1024, signal: options.signal };
  const sdk = Number((await execute(adb, [...prefix, "shell", "getprop", "ro.build.version.sdk"], settings)).stdout.trim());
  if (Number.isInteger(sdk) === false || sdk < 31) throw new Error("Display FPS requires Android 12 or newer (FrameTimeline).");
  const sources = await execute(adb, [...prefix, "shell", "perfetto", "--query"], settings);
  if (sources.stdout.includes("android.surfaceflinger.frametimeline") === false) {
    throw new Error("This Android device does not expose the Perfetto FrameTimeline source.");
  }
  const remote = await deployFpsHelper(adb, options.deviceId, options.signal);
  let firstReady: (() => void) | undefined;
  const timeline = new FrameTimeline(reading => { options.onSample(reading); firstReady?.(); });
  return collectorProcess(adb, [...prefix, "shell", "-T", androidCommand(remote)], {
    signal: options.signal, label: "Display FPS",
    data(chunk, ready) { firstReady = ready; timeline.push(chunk); },
  });
}
