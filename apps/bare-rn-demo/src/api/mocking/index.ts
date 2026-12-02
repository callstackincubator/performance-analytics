/**
 * Enabled only in a perf build (`perfkit-cli build ios|android` sets PERF_MOCKING=1); a normal build leaves it unset.
 * Every request under an origin is answered from the mock bundle `perfkit-cli build` writes (`perf.mock('GET /items', …)`, or `perf.mock('GET auth:/me', …)` for another alias).
 * Requests no mock serves, including hosts not listed in ORIGINS, are blocked (503) so a perf run never hits the real network.
 */

// Your API origin, the same value your HTTP client uses.
import { API_BASE } from "../../data/client";
// Every host the app talks to, by alias. `default` is what a plain 'GET /items' contract route refers to.
const ORIGINS: Record<string, string> = {
  default: API_BASE,
  // auth: "https://auth.yourapp.com",   // → perf.mock('GET auth:/session', …)
};

// A bare React Native tsconfig has no Node types; perfkit-cli/babel replaces process.env.PERF_* at bundle time.
declare const process: { env: Record<string, string | undefined> };

if (process.env.PERF_MOCKING === "1") {
  // require() inside the guard: the perfkit-cli/babel plugin inlines PERF_* at bundle time, so with the flag
  // off this block, the interceptor and the mock bundle are all dropped from the production bundle.
  const { startPerfMocking } = require("perfkit-cli/native") as typeof import("perfkit-cli/native");
  startPerfMocking({
    // Written by `perfkit-cli build` (gitignored): one contract per perf test; the launch picks the test's.
    bundle: require("../../../performance/generated/__bundle__"),
    origins: ORIGINS,
  });
}

export {};
