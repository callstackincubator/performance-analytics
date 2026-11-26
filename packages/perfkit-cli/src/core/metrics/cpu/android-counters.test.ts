import test from "node:test";
import assert from "node:assert/strict";
import { AndroidCpuSampler, parseAndroidReady, parseAndroidSample } from "./android-counters.ts";

const sample = (timestampUs = "1000000", processTicks = "100", threads = [
  { tid: 123, start: "50", ticks: "60", name: "main" }, { tid: 124, start: "51", ticks: "40", name: "worker" },
]) => ({ type: "sample" as const, timestampUs, processTicks, processStart: "42", collectorCpuUs: "100", memoryBytes: 104857600, anonBytes: 62914560, threads });

test("Android CPU uses kernel clock rate, supports multiple cores, and keeps exited-thread CPU in process totals", () => {
  const sampler = new AndroidCpuSampler(100, "42");
  assert.equal(sampler.sample(sample()).cpuPercent, null);
  const reading = sampler.sample(sample("2000000", "300", [{ tid: 123, start: "50", ticks: "160", name: "main" }]));
  assert.equal(reading.intervalUs, 1000000);
  assert.equal(reading.cpuPercent, 200);
  assert.equal(reading.threads[0].cpuPercent, 100);
});

test("Android CPU distinguishes reused thread IDs, clock gaps and counter resets", () => {
  const sampler = new AndroidCpuSampler(250, "42");
  sampler.sample(sample());
  const reading = sampler.sample(sample("2000000", "225", [{ tid: 123, start: "80", ticks: "1", name: "replacement" }]));
  assert.equal(reading.cpuPercent, 50);
  assert.equal(reading.threads[0].cpuPercent, null);
  assert.equal(reading.threads[0].id, "123-80");
  assert.equal(sampler.sample(sample("2000000", "250")).cpuPercent, null);
  assert.equal(sampler.sample(sample("20000000", "300")).cpuPercent, null);
  assert.equal(sampler.sample(sample("21000000", "10")).cpuPercent, null);
  assert.throws(() => sampler.sample({ ...sample(), processStart: "43" }), /restarted/);
  assert.throws(() => parseAndroidSample({ ...sample(), processTicks: "-1" }));
});

test("Android memory is available immediately and rejects missing or invalid byte values", () => {
  const sampler = new AndroidCpuSampler(100, "42");
  const baseline = sampler.sample(sample());
  assert.equal(baseline.cpuPercent, null);
  assert.equal(baseline.memoryBytes, 62914560); // anonymous, not total, RSS
  const reading = sampler.sample({ ...sample("2000000", "150"), anonBytes: 52428800 });
  assert.equal(reading.memoryBytes, 52428800);
  for (const anonBytes of [undefined, -1, 1.5, 9007199254740992, "104857600"]) {
    assert.throws(() => parseAndroidSample({ ...sample(), anonBytes }));
  }
});

test("cumulative CPU time converts clock ticks to microseconds", () => {
  const sampler = new AndroidCpuSampler(100, "42");
  assert.equal(sampler.cumulativeCpuUs(sample("1", "250")), 2_500_000);
});

test("ready records are validated", () => {
  const ok = { type: "ready", pid: 123, collectorPid: 9, clockTicks: 100, processStart: "42" };
  assert.equal(parseAndroidReady(ok).pid, 123);
  assert.throws(() => parseAndroidReady({ ...ok, pid: 0 }));
  assert.throws(() => parseAndroidReady({ ...ok, clockTicks: 0 }));
  assert.throws(() => parseAndroidReady({ ...ok, type: "sample" }));
});
