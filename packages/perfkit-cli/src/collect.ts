import type { MockSpec } from './mock.ts';
import type { EnvironmentConfig } from './environment.ts';
/** Filled by perf() in PERF_COLLECT_ONLY mode (the `perfkit-cli mocks` CLI): each test's resolved mocks, read from its scope chain. */
export const collected: { title: string; mocks: Record<string, MockSpec>; file?: string; device?: string; /** The effective `perf.environment()` per platform (scopes only; `perfReporter({ environment })` defaults load with e2e.config.ts, not here). */ environment?: { ios?: EnvironmentConfig; android?: EnvironmentConfig } }[] = [];
