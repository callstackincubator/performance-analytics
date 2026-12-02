import type { MockSpec } from './mock.ts';
import type { EnvironmentConfig } from './environment.ts';
import type { UnmockedPolicy } from './native/contract.ts';
import type { DeviceInput } from './reference-device.ts';
/** Filled by perf() in PERF_COLLECT_ONLY mode (the `perfkit-cli mocks` CLI): each test's resolved mocks, read from its scope chain. */
export const collected: { title: string; mocks: Record<string, MockSpec>; /** `perf.runs(n)` of the scope chain; absent = not declared. */ runs?: number; file?: string; /** Where the perf() call is in the contract file (absolute path, 1-based line and column): `budget capture` edits the source there. */ site?: { file: string; line: number; col: number }; /** `perf.device({ ios, android })`: the reference device per platform. */ devices?: DeviceInput; /** `perf.network({ unmocked })` of the scope chain; absent = `block`. */ unmocked?: UnmockedPolicy; /** The effective `perf.environment()` per platform (scopes only; `perfReporter({ environment })` defaults load with e2e.config.ts, not here). */ environment?: { ios?: EnvironmentConfig; android?: EnvironmentConfig } }[] = [];
