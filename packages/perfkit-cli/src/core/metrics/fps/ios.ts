import { access } from "node:fs/promises";
import { nativePath } from "../native.ts";
import { collectorProcess } from "../spawn.ts";
import type { Monitor } from "../types.ts";
import type { FrameReading } from "./frame-timeline.ts";

export function parseFpsReading(line: string): { fps: number | null } {
  const value = JSON.parse(line) as Record<string, unknown> | null;
  const keys = value && typeof value === "object" ? Object.keys(value) : [];
  const fps = value?.fps;
  const ok = keys.length === 1 && (fps === null || (typeof fps === "number" && Number.isFinite(fps) && fps >= 0 && fps <= 1000));
  if (!ok) throw new Error("The iPhone FPS collector returned an invalid sample.");
  return { fps: fps as number | null };
}

/** Physical iPhone display FPS: Instruments' CoreAnimationFramesPerSecond counter, read by the Rust helper. */
export async function startIosFps(options: { deviceId: string; signal: AbortSignal; onSample: (reading: FrameReading) => void }, helper = nativePath("ios-fps/mobile-dev-ios-fps")): Promise<Monitor> {
  if (process.platform !== "darwin") throw new Error("iPhone Display FPS requires macOS.");
  await access(helper);
  let pending = "";
  let previous: number | undefined;
  return collectorProcess(helper, ["fps", options.deviceId], { signal: options.signal, label: "Display FPS", data(chunk, ready) {
    pending += chunk.toString("utf8");
    if (pending.length > 65536) throw new Error("The iPhone FPS collector returned an oversized sample.");
    let newline = pending.indexOf("\n");
    while (newline >= 0) {
      const line = pending.slice(0, newline);
      pending = pending.slice(newline + 1);
      const reading = parseFpsReading(line);
      const now = performance.now() / 1000;
      const interval = previous === undefined ? 0 : now - previous;
      const fps = interval > 0 && interval < 2.5 ? reading.fps : null;
      options.onSample({ fps, interval, recordedAt: now });
      previous = now;
      ready();
      newline = pending.indexOf("\n");
    }
  } });
}
