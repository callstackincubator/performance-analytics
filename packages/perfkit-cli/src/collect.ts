import type { MockSpec } from './mock.ts';
import type { EnvironmentConfig } from './environment.ts';
import type { UnmockedPolicy } from './native/contract.ts';
/** Filled by perf() in PERF_COLLECT_ONLY mode (the `perfkit-cli mocks` CLI): each test's resolved mocks, read from its scope chain. */
export const collected: { title: string; mocks: Record<string, MockSpec>; file?: string; device?: string; /** `perf.device({ ios, android })`: the effective device per platform (when any scope named one per platform; `device` is then the plain one, if any). */ devices?: { ios?: string; android?: string }; /** `perf.network({ unmocked })` of the scope chain; absent = `block`. */ unmocked?: UnmockedPolicy; /** The effective `perf.environment()` per platform (scopes only; `perfReporter({ environment })` defaults load with e2e.config.ts, not here). */ environment?: { ios?: EnvironmentConfig; android?: EnvironmentConfig } }[] = [];
