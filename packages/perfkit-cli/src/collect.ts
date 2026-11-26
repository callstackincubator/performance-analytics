import type { MockSpec } from './mock.ts';
/** Filled by perf() in PERF_COLLECT_ONLY mode (the `perfkit-cli mocks` CLI): each test's resolved mocks, read from its scope chain. */
export const collected: { title: string; mocks: Record<string, MockSpec>; file?: string; device?: string }[] = [];
