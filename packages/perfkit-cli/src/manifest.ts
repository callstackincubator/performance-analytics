import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { GENERATED_DIR, fixturesInUse, prepareMock, resolveMock, type FixtureFile, type Progress } from './fixtures.ts';
import type { MockSpec } from './mock.ts';
import { sha } from './hash.ts';
import { contractFiles } from './startup-contract.ts';
import type { UnmockedPolicy } from './native/contract.ts';
import type { DeviceInput } from './reference-device.ts';
import { assertUniqueTitles } from './duplicate-titles.ts';

export const MANIFEST_FILE = '.perf/build-manifest.json';

export type ManifestTest = {
  /** The test's full title (describe titles + own title): what `perfkit-cli run` looks up. */
  id: string;
  /** Contract file the test lives in (basename). */
  file?: string;
  /** Hash of the test's resolved mocks (see `mocksHash`). */
  mocksHash: string;
};
export type BuildManifest = {
  version: 1;
  builtAt: string;
  tests: ManifestTest[];
  /** The test filters `perfkit-cli build` was given (none = every test); shown when a run selects a test the bundle lacks. */
  filters?: string[];
  /** The app each platform's last build left, and the copy kept of it (see kept-build.ts). */
  builds?: Partial<Record<'ios' | 'android', BuildRecord>>;
};

/** What `perfkit-cli build <platform>` made, recorded so `perfkit-cli run --device` can tell whether a device has it, and re-install it. */
export type BuildRecord = {
  /** Identity of this build (a new one per build). */
  id: string;
  builtAt: string;
  /** The app's bundle id / package. */
  appId: string;
  /** What the build was made for: a simulator `.app` cannot go on a phone, nor the reverse. */
  deviceKind: 'simulator' | 'emulator' | 'device';
  /** The tests and filters this build bundled (the manifest's `tests` / `filters` at that time): the build is stale when the contracts no longer match them. */
  tests: ManifestTest[];
  filters: string[];
  /** The kept copy (apk files / the `.app`), paths relative to the project root. Absent when it could not be saved. */
  kept?: string[];
  /** Why no copy was kept. */
  keptError?: string;
  /** Ids of the devices that have this build installed, as perfkit-cli last put it there. */
  installedOn: string[];
};

export type ContractTest = { title: string; mocks: Record<string, MockSpec>; /** `perf.runs(n)`, when declared. */ runs?: number; file?: string; /** Where the perf() call is in the contract file (absolute path, 1-based line/column). */ site?: { file: string; line: number; col: number }; /** `perf.device`: the reference device per platform. */ devices?: DeviceInput; /** `perf.network({ unmocked })`; absent = `block`. */ unmocked?: UnmockedPolicy };

/**
 * Identity of a test's merged mocks: per-route fixture hashes (type source/description/options), order independent. A `passthrough`
 * policy is part of the identity (it is compiled into the bundle); the default `block` leaves the hash as it always was.
 */
export function mocksHash(mocks: Record<string, MockSpec>, root: string, unmocked: UnmockedPolicy = 'block'): string {
  const parts = Object.keys(mocks)
    .sort()
    .map((route) => [route, prepareMock(route, mocks[route], root).hash]);
  return sha(unmocked === 'passthrough' ? [parts, 'unmocked:passthrough'] : parts);
}

export function writeManifest(root: string, tests: ManifestTest[], now = new Date(), filters: string[] = []): string {
  const abs = join(root, MANIFEST_FILE);
  mkdirSync(join(abs, '..'), { recursive: true });
  const builds = readManifest(root)?.builds; // the other platform's record survives
  const manifest: BuildManifest = { version: 1, builtAt: now.toISOString(), tests, filters, ...(builds ? { builds } : {}) };
  writeFileSync(abs, JSON.stringify(manifest, null, 2) + '\n');
  return abs;
}

/** Returns undefined when there is no (or an unreadable/foreign) manifest. */
export function readManifest(root: string): BuildManifest | undefined {
  const abs = join(root, MANIFEST_FILE);
  if (!existsSync(abs)) return undefined;
  try {
    const m = JSON.parse(readFileSync(abs, 'utf8')) as BuildManifest;
    return m?.version === 1 && Array.isArray(m.tests) ? m : undefined;
  } catch {
    return undefined;
  }
}

/** Replaces one platform's build record in the manifest (which must exist: `perfkit-cli build` writes it first). */
export function writeBuildRecord(root: string, platform: 'ios' | 'android', record: BuildRecord): void {
  const m = readManifest(root);
  if (!m) return;
  writeFileSync(join(root, MANIFEST_FILE), JSON.stringify({ ...m, builds: { ...m.builds, [platform]: record } }, null, 2) + '\n');
}

/** Fail-fast check `perfkit-cli run` does before launching the app. Returns the error message, or undefined when the build matches. */
export function checkManifest(root: string, id: string, hash: string): string | undefined {
  const entry = readManifest(root)?.tests.find((t) => t.id === id);
  if (!entry) return `${id} isn't in the perf build. Run perfkit-cli build <test> (or with no filter).`;
  if (entry.mocksHash !== hash) return `Mocks (or the network policy) for ${id} changed since the last build. Run perfkit-cli build.`;
  return undefined;
}

/**
 * Which of all the project's tests a `e2e list` output selects. Lines look like `<file> › <title> [<target>] #tag`; a test's title
 * already holds its describe titles joined by ` › `. With `perf.runs(n)` > 1 each run sits under a `run i/n` describe, which is not
 * part of the title, so it is dropped before matching.
 */
export function selectedTests(listOutput: string, all: ContractTest[]): ContractTest[] {
  const lines = listOutput.split('\n').map((l) => l.replace(/ › run \d+\/\d+(?= › )/g, ''));
  return all.filter((t) => lines.some((l) => (t.file ? l.includes(`${t.file} › ${t.title} [`) : l.includes(`› ${t.title} [`) || l.startsWith(`${t.title} [`))));
}

/**
 * Upfront check of `perfkit-cli run`: every selected test must be in the bundle the app was built with. Returns the error message
 * (missing tests, the filter the bundle was built with, the rebuild command), or undefined when all are bundled.
 */
export function unbundledProblem(selected: readonly string[], manifest: BuildManifest | undefined): string | undefined {
  if (!selected.length) return undefined;
  const have = new Set(manifest?.tests.map((t) => t.id));
  const missing = selected.filter((id) => !have.has(id));
  if (!missing.length) return undefined;
  const built = !manifest
    ? 'there is no perf build (.perf/build-manifest.json is missing)'
    : manifest.filters?.length
      ? `the bundle was built with the filter: ${manifest.filters.join(' ')}`
      : 'the bundle was built with no filter (or by an older perfkit-cli that did not record it)';
  return (
    `perfkit-cli run: ${missing.length} selected test${missing.length === 1 ? ' is' : 's are'} not in the app's mock bundle:\n` +
    missing.map((m) => `  - ${m}`).join('\n') +
    `\n${built.charAt(0).toUpperCase()}${built.slice(1)}.\nRebuild so the bundle includes them: perfkit-cli build <ios|android> (no filter = every test, or filters that match them), then run again.`
  );
}

/**
 * Fail-fast check of `perfkit-cli run`: every selected test's mock fixtures must exist and match the contract, and the build must have
 * been made with them. Returns the error message, or undefined when all is in order. Tests absent from the manifest are `unbundledProblem`'s.
 */
export function mocksProblem(root: string, selected: readonly ContractTest[], manifest: BuildManifest | undefined): string | undefined {
  const bad: string[] = [];
  const policy: string[] = [];
  for (const t of selected) {
    const missing = Object.entries(t.mocks).filter(([route, spec]) => !fixtureCurrent(root, route, spec)).map(([route]) => route);
    if (missing.length) bad.push(`  - ${t.title}: no current fixture for ${missing.join(', ')}`);
    else {
      const entry = manifest?.tests.find((m) => m.id === t.title);
      if (!entry || entry.mocksHash === mocksHash(t.mocks, root, t.unmocked)) continue;
      // the recorded hash folds in the network policy: if it matches the mocks under the other policy, only the policy changed
      const other = (t.unmocked ?? 'block') === 'block' ? 'passthrough' : 'block';
      if (entry.mocksHash === mocksHash(t.mocks, root, other)) policy.push(`  - ${t.title}`);
      else bad.push(`  - ${t.title}: mocks changed since the last build`);
    }
  }
  const parts: string[] = [];
  if (bad.length) parts.push(`perfkit-cli run: ${bad.length} selected test${bad.length === 1 ? ' has' : 's have'} no up-to-date mocks:\n${bad.join('\n')}\nGenerate them and rebuild: perfkit-cli mocks, then perfkit-cli build <ios|android>, then run again.`);
  if (policy.length) parts.push(`perfkit-cli run: perf.network({ unmocked }) changed since the last build for ${policy.length} selected test${policy.length === 1 ? '' : 's'}:\n${policy.join('\n')}\nThe mocks are unchanged, but the policy is compiled into the app's bundle. Rebuild (no mocks are regenerated): perfkit-cli build <ios|android>, then run again.`);
  return parts.length ? parts.join('\n') : undefined;
}

export type SyncOptions = {
  autoGenerate: boolean;
  progress?: Progress;
  warn?: (message: string) => void;
  /** Every contract in the project (not just `tests`): their fixtures survive orphan cleanup. Defaults to `tests`. */
  allTests?: ContractTest[];
  /** Injected in tests; defaults to the model-backed resolver. */
  generate?: typeof resolveMock;
};

export function fixtureCurrent(root: string, route: string, spec: MockSpec): boolean {
  const { hash } = prepareMock(route, spec, root);
  const dir = join(root, GENERATED_DIR);
  if (!existsSync(dir)) return false;
  // fixtures are named <route>.<input>.<hash8>.mock.json; check meta so a renamed/foreign file never counts
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.mock.json') || name !== basename(name) || !name.includes(`.${hash.slice(0, 8)}.`)) continue;
    try {
      const meta = (JSON.parse(readFileSync(join(dir, name), 'utf8')) as FixtureFile).meta;
      if (meta.route === route && meta.hash === hash) return true;
    } catch {
      // unreadable: not current
    }
  }
  return false;
}

/**
 * Makes every selected test's fixtures current. Matching hash → reused untouched. Otherwise `autoGenerate` true warns and
 * regenerates; false throws (nothing is generated) telling the user to run `perfkit-cli mocks`.
 * Returns the manifest entries for the tests.
 */
export async function syncMocks(root: string, tests: ContractTest[], opts: SyncOptions): Promise<ManifestTest[]> {
  const warn = opts.warn ?? ((m) => console.warn(m));
  const stale: { test: string; route: string; spec: MockSpec }[] = [];
  for (const t of tests) {
    for (const [route, spec] of Object.entries(t.mocks)) {
      if (!fixtureCurrent(root, route, spec)) stale.push({ test: t.title, route, spec });
    }
  }
  if (stale.length) {
    const list = stale.map((s) => `${s.test} · ${s.route}`).join(', ');
    if (!opts.autoGenerate) {
      throw new Error(`Mocks changed or missing for: ${list}. mocks.autoGenerate is false in perf.config.ts: run perfkit-cli mocks, then perfkit-cli build again.`);
    }
    warn(`perfkit-cli build: mocks changed or missing, regenerating: ${list}`);
    const generate = opts.generate ?? resolveMock;
    const inUse = fixturesInUse(root, opts.allTests ?? tests);
    const done = new Set<string>();
    for (const s of stale) {
      const key = `${s.route}\0${prepareMock(s.route, s.spec, root).hash}`;
      if (done.has(key)) continue; // same fixture shared by several tests
      done.add(key);
      await generate(s.route, s.spec, root, s.test, opts.progress, inUse);
    }
  }
  return tests.map((t) => ({ id: t.title, ...(t.file ? { file: t.file } : {}), mocksHash: mocksHash(t.mocks, root, t.unmocked) }));
}

/**
 * Loads `performance/*.perf.ts` with perf() in registration-only mode (as `perfkit-cli mocks` does) and returns the tests that
 * match `filters` (a contract file name, or a case-insensitive title substring; none = all). Throws when a filter matches nothing.
 */
export async function loadContracts(root: string, filters: string[] = []): Promise<ContractTest[]> {
  return filterContracts(await loadAllContracts(root), filters);
}

/** Every perf() test the project runs (`performance/*.perf.ts`, or the built-in app start test when there is none), registration only. */
export async function loadAllContracts(root: string): Promise<ContractTest[]> {
  process.env.PERF_COLLECT_ONLY = '1';
  const files = await contractFiles(root);
  const { collected } = await import('./collect.ts');
  const { pathToFileURL } = await import('node:url');
  (await import('./ts-esm.ts')).treatProjectTsAsEsm();
  const emitWarning = process.emitWarning.bind(process) as (...a: unknown[]) => void;
  // contracts are .ts files in a project without "type": "module"; drop only Node's reparse warning
  process.emitWarning = ((w: unknown, ...a: unknown[]) => {
    const code = (a[0] as { code?: string } | undefined)?.code ?? a[1];
    if (code === 'MODULE_TYPELESS_PACKAGE_JSON' || (w as { code?: string })?.code === 'MODULE_TYPELESS_PACKAGE_JSON') return;
    emitWarning(w, ...a);
  }) as typeof process.emitWarning;
  try {
    for (const f of files) await import(pathToFileURL(f).href);
  } finally {
    process.emitWarning = emitWarning as typeof process.emitWarning;
  }
  assertUniqueTitles(collected); // before any build or device work: titles select tests (--grep) and match reports
  return [...collected];
}

/** Tests matching `filters` (contract file name, or case-insensitive title substring; none = all). Throws when a filter matches nothing. */
export function filterContracts(all: ContractTest[], filters: string[]): ContractTest[] {
  if (!filters.length) return all;
  const picked = new Set<ContractTest>();
  for (const f of filters) {
    const hits = all.filter((t) => t.file === basename(f) || t.title.toLowerCase().includes(f.toLowerCase()));
    if (!hits.length) throw new Error(`no perf test matches '${f}' (have: ${all.map((t) => t.title).join(' | ') || 'none'}). Build args go after \`--\`.`);
    hits.forEach((h) => picked.add(h));
  }
  return all.filter((t) => picked.has(t));
}
