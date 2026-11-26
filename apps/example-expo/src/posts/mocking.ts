/**
 * Enabled only in a perf build (`perfkit-cli build ios|android` sets PERF_MOCKING=1); a normal build leaves it unset.
 * Requests under the origin are answered from the mock bundle `perfkit-cli build` writes; anything else is blocked (503).
 */
import { API_BASE } from './client';

if (process.env.PERF_MOCKING === '1') {
  // require() inside the guard: the perfkit-cli/babel plugin inlines PERF_* at bundle time, so with the flag
  // off this block and the mock bundle are dropped from the production bundle.
  const { startPerfMocking } =
    require('perfkit-cli/native') as typeof import('perfkit-cli/native');
  startPerfMocking({
    origins: { default: API_BASE },
    // Written by `perfkit-cli build` (gitignored): one contract per perf test; the launch picks the test's.
    bundle: require('../../performance/generated/__bundle__'),
  });
}

export {};
