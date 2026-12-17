import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { MockSpec } from './mock.ts';
import { askModel } from './model.ts';
import { contractsContext, projectRoot, resolveTypeSource } from './project.ts';
import { sha, seedOf } from './hash.ts';
import { packedIdentity } from './packed-mocks.ts';
import { runInSandbox } from './sandbox.ts';
import { validateAgainstType, validateConsistent } from './shape.ts';

/** Reports that a (slow) model call is running; the CLI passes a spinner, a test run a plain log line. */
export type Progress = { start(message: string): void; stop(message: string, failed?: boolean): void };

export const GENERATED_DIR = 'performance/generated';

/** On-disk fixture: data plus everything needed to audit and reproduce it. */
export type FixtureFile = {
  meta: {
    route: string;
    kind: MockSpec['kind'];
    hash: string;
    /** type name or description. */
    input: string;
    options: Record<string, unknown>;
    /** Title of the perf() test that generated it; orphan cleanup is scoped to owner + route. */
    owner?: string;
    model: string;
    generatedAt: string;
    items: number;
    contextFiles: string[];
  };
  /** JS source of `(i, rng) => item`, written by the model. Data below is generator × seed. */
  generator: string;
  data: unknown[];
};

export type ResolvedMock = {
  route: string;
  /** Path relative to the project root. */
  file: string;
  hash: string;
  status: 'generated' | 'reused';
  items: number;
  kind: MockSpec['kind'];
  input: string;
  generateMs: number;
  body: unknown[];
};

const SYSTEM = `You write deterministic fixture generators for a mobile app's fake API.
Reply with ONE JSON object and nothing else (no markdown fences):
{"items": <integer>, "generator": "<JavaScript arrow function source>"}
The generator has the signature (i, rng) => item, where i is the zero-based index and rng() is a seeded
random number in [0,1). Rules: pure JS; the source must not contain the words require, import, process, globalThis,
eval, Function, constructor, __proto__, fetch or child_process (it runs in a sandbox and is rejected otherwise), never Math.random/Date.now (use rng),
every call returns a plain JSON-serialisable object, ids unique per i, realistic varied values
(names, emails, cities, text), and exactly the field names/types of the given shape.`;

export function fixtureName(route: string, input: string, hash: string): string {
  const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 32);
  return `${slug(route)}.${slug(input)}.${hash.slice(0, 8)}.mock.json`;
}

function parseModelJson(text: string): { items?: number; generator: string } {
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  const parsed = JSON.parse(cleaned.slice(start, end + 1));
  if (typeof parsed.generator !== 'string') throw new Error('model reply has no "generator" string');
  return parsed;
}

/** Runs the model-written generator in a locked-down child process (see sandbox.ts). */
export function runGenerator(generator: string, items: number, seed: number): unknown[] {
  return runInSandbox(generator, items, seed);
}

type Prepared = {
  input: string;
  hash: string;
  prompt: string;
  contextFiles: string[];
};

/** Everything that decides a fixture's identity. Comment/whitespace-only edits to types leave `hash` unchanged. */
export function prepareMock(route: string, spec: MockSpec, root = projectRoot()): Prepared {
  const packed = packedIdentity(root, route, spec);
  if (packed) return { ...packed, prompt: '', contextFiles: [] };
  if (spec.kind === 'generate') {
    const { source, file } = resolveTypeSource(root, spec.type);
    return {
      input: spec.type,
      contextFiles: [file],
      hash: sha({ kind: 'generate', source, options: spec.options }),
      prompt: `Route: ${route}\nThe response is a JSON array of ${spec.type}, with exactly ${spec.options.items} items.\nTypeScript shape (from ${file}):\n\n${source}\n\nReply with items = ${spec.options.items}.`,
    };
  }
  const ctx = contractsContext(root);
  return {
    input: spec.description,
    contextFiles: ctx.files,
    hash: sha({ kind: 'describe', description: spec.description, options: spec.options, contracts: ctx.text }),
    prompt: `Route: ${route}\nThe response is a JSON array. Description of the data wanted:\n"${spec.description}"\n\nThe app's API type declarations (match their field names and types exactly):\n\n${ctx.text}\n\nDecide "items" from the description.`,
  };
}

export const fixtureKey = (route: string, hash: string) => `${route}\0${hash}`;

/** `route + hash` of every fixture the given contracts reference. Pass ALL contracts, not a filtered subset. */
export function fixturesInUse(root: string, tests: { mocks: Record<string, MockSpec> }[]): Set<string> {
  const used = new Set<string>();
  for (const t of tests) for (const [route, spec] of Object.entries(t.mocks)) used.add(fixtureKey(route, prepareMock(route, spec, root).hash));
  return used;
}

/**
 * Deletes the fixtures a perf() test (`owner`) left behind for `route` when its hash changed — a type, description,
 * `items` or `seed` change. Fixtures of other tests are kept even when they share route and input (e.g. 900 vs 3000
 * users). Fixtures without an owner (written before owners existed) fall back to route + input + options matching.
 * A fixture any current contract still uses (`inUse`, see `fixturesInUse`) is never removed: fixtures are content-addressed,
 * so two tests with the same type and options share one file while `meta.owner` names only the first.
 * Only touches `*.mock.json` directly inside `<root>/performance/generated/`. Returns the removed paths (relative to root).
 */
export function removeOrphans(
  root: string,
  route: string,
  input: string,
  options: unknown,
  keepHash: string,
  owner?: string,
  inUse?: ReadonlySet<string>,
): string[] {
  const dir = join(root, GENERATED_DIR);
  if (!existsSync(dir)) return [];
  const removed: string[] = [];
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.mock.json') || name !== basename(name)) continue;
    const abs = join(dir, name);
    try {
      const meta = (JSON.parse(readFileSync(abs, 'utf8')) as FixtureFile).meta;
      if (meta.route !== route || meta.hash === keepHash || inUse?.has(fixtureKey(meta.route, meta.hash))) continue;
      const sameOwner = owner !== undefined && meta.owner === owner;
      const legacyMatch =
        meta.owner === undefined && meta.input === input && JSON.stringify(meta.options) === JSON.stringify(options);
      if (sameOwner || legacyMatch) {
        unlinkSync(abs);
        removed.push(join(GENERATED_DIR, name));
      }
    } catch {
      // unreadable or foreign file: leave it
    }
  }
  return removed;
}

/**
 * Returns the fixture for one `data` entry, calling the model only when the content hash has no file yet.
 * Hash = sha256 of the normalised type declarations (comments/whitespace ignored) + description + options.
 */
export async function resolveMock(
  route: string,
  spec: MockSpec,
  root = projectRoot(),
  owner?: string,
  progress?: Progress,
  inUse?: ReadonlySet<string>,
): Promise<ResolvedMock> {
  const { input, hash, prompt, contextFiles } = prepareMock(route, spec, root);
  const typeSource = spec.kind === 'generate' ? resolveTypeSource(root, spec.type).source : '';
  const seed = spec.options.seed ?? 0;
  const dir = join(root, GENERATED_DIR);
  const file = join(GENERATED_DIR, fixtureName(route, input, hash));
  const abs = join(root, file);

  if (existsSync(abs)) {
    const fx = JSON.parse(readFileSync(abs, 'utf8')) as FixtureFile;
    if (fx.meta.hash === hash) {
      return { route, file, hash, status: 'reused', items: fx.data.length, kind: spec.kind, input, generateMs: 0, body: fx.data };
    }
  }

  const t0 = Date.now();
  const what = `${route} (${spec.kind === 'generate' ? spec.type : 'described'})`;
  progress?.start(`Generating mock ${what}`);
  let lastError = '';
  let reply: { items: number; generator: string; data: unknown[] } | undefined;
  let modelLabel = '?';
  for (let attempt = 0; attempt < 3 && !reply; attempt++) {
    const asked = await askModel(lastError ? `${prompt}\n\nYour previous reply was rejected: ${lastError}` : prompt, SYSTEM, root).catch((e) => {
      progress?.stop(`Mock ${what} failed`, true);
      throw e;
    });
    modelLabel = asked.label;
    try {
      const candidate = parseModelJson(asked.text);
      const items = spec.kind === 'generate' ? spec.options.items : Number(candidate.items);
      if (!Number.isInteger(items) || items < 0 || items > 100_000) throw new Error(`bad items: ${candidate.items}`);
      const sample = runGenerator(candidate.generator, Math.min(items, 5), seedOf(String(seed)));
      const bad =
        spec.kind === 'generate'
          ? validateAgainstType(sample, typeSource, spec.type)
          : validateConsistent(sample);
      if (bad) throw new Error(bad);
      // Full run inside the retry loop too, so size/shape problems that only show up past item 5 are fed back.
      const full = runGenerator(candidate.generator, items, seed);
      const fullBad =
        spec.kind === 'generate' ? validateAgainstType(full, typeSource, spec.type) : validateConsistent(full);
      if (fullBad) throw new Error(fullBad);
      reply = { items, generator: candidate.generator, data: full };
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
  }
  if (!reply) {
    progress?.stop(`Mock ${what} failed`, true);
    throw new Error(`mock ${route}: model produced no usable generator (${lastError})`);
  }

  const data = reply.data;
  const fixture: FixtureFile = {
    meta: {
      route,
      kind: spec.kind,
      hash,
      input,
      options: spec.options as Record<string, unknown>,
      owner,
      model: modelLabel,
      generatedAt: new Date().toISOString(),
      items: data.length,
      contextFiles,
    },
    generator: reply.generator,
    data,
  };
  mkdirSync(dir, { recursive: true });
  writeFileSync(abs, JSON.stringify(fixture, null, 1) + '\n');
  removeOrphans(root, route, input, spec.options, hash, owner, inUse);
  progress?.stop(`Generated mock ${what}`);
  return { route, file, hash, status: 'generated', items: data.length, kind: spec.kind, input, generateMs: Date.now() - t0, body: data };
}

/**
 * Read-only counterpart of `resolveMock` for `perfkit-cli run`: returns the fixture `perfkit-cli build` made, never calls the model.
 * Throws when it is missing (deleted or never built).
 */
export function loadMock(route: string, spec: MockSpec, root = projectRoot()): ResolvedMock {
  const { input, hash } = prepareMock(route, spec, root);
  const file = join(GENERATED_DIR, fixtureName(route, input, hash));
  const abs = join(root, file);
  if (!existsSync(abs)) throw new Error(`Fixture for ${route} is missing (${file}). Run perfkit-cli build.`);
  const fx = JSON.parse(readFileSync(abs, 'utf8')) as FixtureFile;
  if (fx.meta.hash !== hash) throw new Error(`Fixture for ${route} (${file}) does not match its contract. Run perfkit-cli build.`);
  return { route, file, hash, status: 'reused', items: fx.data.length, kind: spec.kind, input, generateMs: 0, body: fx.data };
}

/**
 * Deletes every `*.mock.json` directly inside `<root>/performance/generated/` whose (route, hash) is not in `used`.
 * `used` must come from ALL current contracts. Unreadable/foreign files are kept. Returns removed paths (relative to root).
 */
export function pruneFixtures(root: string, used: { route: string; hash: string }[]): string[] {
  const dir = join(root, GENERATED_DIR);
  if (!existsSync(dir)) return [];
  const keep = new Set(used.map((u) => `${u.route}\0${u.hash}`));
  const removed: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    if (!name.endsWith('.mock.json') || name !== basename(name)) continue;
    const abs = join(dir, name);
    try {
      const meta = (JSON.parse(readFileSync(abs, 'utf8')) as FixtureFile).meta;
      if (typeof meta?.route !== 'string' || typeof meta?.hash !== 'string') continue;
      if (keep.has(`${meta.route}\0${meta.hash}`)) continue;
      unlinkSync(abs);
      removed.push(join(GENERATED_DIR, name));
    } catch {
      // unreadable or foreign file: leave it
    }
  }
  return removed;
}
