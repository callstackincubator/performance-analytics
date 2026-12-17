/**
 * Mock identities shipped in a test package (`perfkit-cli pack`).
 *
 * A mock's hash covers the app's type declarations, so checking that a fixture is current reads the app's `src/`. A package goes to another
 * machine and must not carry the app's source, so `pack` checks the fixtures here and ships the resulting identities instead.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sha } from './hash.ts';
import type { MockSpec } from './mock.ts';

export const PACKED_MOCKS_FILE = '.perf/packed-mocks.json';

export type MockIdentity = { input: string; hash: string };
export type PackedMocks = Record<string, MockIdentity>;

/** What a contract says about a mock, which is all a package can be asked with. */
export const packedMockKey = (route: string, spec: MockSpec): string => sha([route, spec]);

/** The shipped identity of a mock; undefined in a project, where the sources are there to compute it. */
export function packedIdentity(root: string, route: string, spec: MockSpec): MockIdentity | undefined {
  const file = join(root, PACKED_MOCKS_FILE);
  if (!existsSync(file)) return undefined;
  const identity = (JSON.parse(readFileSync(file, 'utf8')) as PackedMocks)[packedMockKey(route, spec)];
  if (!identity) throw new Error(`the mock of ${route} is not in this test package: pack it again (perfkit-cli pack)`);
  return identity;
}
