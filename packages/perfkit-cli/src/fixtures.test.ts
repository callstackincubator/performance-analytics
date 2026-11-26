import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { GENERATED_DIR, fixtureKey, pruneFixtures, prepareMock, removeOrphans } from './fixtures.ts';
import { parseMocksArgs } from './args.ts';
import { mock } from './mock.ts';
import { typeDeclarations } from './project.ts';

const roots: string[] = [];
function project(types: string, client = 'export const API = "https://x.test";\n'): string {
  const root = mkdtempSync(join(tmpdir(), 'perf-fx-'));
  roots.push(root);
  mkdirSync(join(root, 'src/api'), { recursive: true });
  writeFileSync(join(root, 'e2e.config.ts'), 'export default {};\n');
  writeFileSync(join(root, 'src/api/types.ts'), types);
  writeFileSync(join(root, 'src/api/client.ts'), client);
  return root;
}
after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

const TYPES = `export type Company = { name: string };
export type User = {
  id: number;
  name: string;
  company: Company;
};
`;
const COMMENTED = `/** API contracts. */
export type Company = {
  // the company name
  name: string; /* trailing */
};

export type User = {
  /** primary key */
  id: number;
  name: string;   // display name
  company: Company;
};
`;

const generate = mock.generate('User', { items: 10, seed: 1 });
const describe_ = mock.describe('50 users, 10% without avatar', { seed: 1 });

test('generate: comment/whitespace-only change keeps the hash', () => {
  const a = prepareMock('GET /users', generate, project(TYPES));
  const b = prepareMock('GET /users', generate, project(COMMENTED));
  assert.equal(a.hash, b.hash);
});

test('generate: a type change gives a new hash', () => {
  const a = prepareMock('GET /users', generate, project(TYPES));
  const b = prepareMock('GET /users', generate, project(TYPES.replace('name: string;', 'name: string | null;')));
  assert.notEqual(a.hash, b.hash);
});

test('describe: comments in client.ts and types change nothing; a type change does', () => {
  const a = prepareMock('GET /users', describe_, project(TYPES, 'export const A = 1;\n'));
  const b = prepareMock('GET /users', describe_, project(COMMENTED, '// new comment\nexport const A = 1; // x\nexport const B = 2;\n'));
  assert.equal(a.hash, b.hash);
  const c = prepareMock('GET /users', describe_, project(TYPES.replace('id: number;', 'id: string;')));
  assert.notEqual(a.hash, c.hash);
});

test('typeDeclarations ignores comments but keeps string literals', () => {
  assert.equal(typeDeclarations('type A = "a//b"; // gone\nconst x = 1;'), 'type A="a//b";');
});

test('removeOrphans deletes only same route+input fixtures with another hash, inside generated/', () => {
  const root = project(TYPES);
  const dir = join(root, GENERATED_DIR);
  mkdirSync(dir, { recursive: true });
  const write = (name: string, route: string, input: string, hash: string, options: unknown = { items: 1 }) =>
    writeFileSync(join(dir, name), JSON.stringify({ meta: { route, input, hash, options }, data: [] }));
  write('old.mock.json', 'GET /users', 'User', 'aaa');
  write('keep.mock.json', 'GET /users', 'User', 'bbb');
  write('other-input.mock.json', 'GET /users', 'Other', 'aaa');
  write('other-options.mock.json', 'GET /users', 'User', 'ccc', { items: 2 });
  write('other-route.mock.json', 'GET /posts', 'User', 'aaa');
  writeFileSync(join(dir, 'notes.txt'), 'x');
  writeFileSync(join(root, 'outside.mock.json'), '{}');

  const removed = removeOrphans(root, 'GET /users', 'User', { items: 1 }, 'bbb');
  assert.deepEqual(removed, [join(GENERATED_DIR, 'old.mock.json')]);
  assert.deepEqual(readdirSync(dir).sort(), ['keep.mock.json', 'notes.txt', 'other-input.mock.json', 'other-options.mock.json', 'other-route.mock.json']);
  assert.ok(existsSync(join(root, 'outside.mock.json')));
});

test('removeOrphans with an owner drops that test\'s fixture after an items/seed change, keeps other tests\' fixtures', () => {
  const root = project(TYPES);
  const dir = join(root, GENERATED_DIR);
  mkdirSync(dir, { recursive: true });
  const write = (name: string, owner: string, hash: string, options: unknown) =>
    writeFileSync(join(dir, name), JSON.stringify({ meta: { route: 'GET /users', input: 'User', hash, options, owner }, data: [] }));
  write('a-900.mock.json', 'list 900', 'aaa', { items: 900, seed: 42 });
  write('a-1000.mock.json', 'list 900', 'bbb', { items: 1000, seed: 42 });
  write('b-3000.mock.json', 'stress 3000', 'ccc', { items: 3000, seed: 3 });

  const removed = removeOrphans(root, 'GET /users', 'User', { items: 1000, seed: 42 }, 'bbb', 'list 900');
  assert.deepEqual(removed, [join(GENERATED_DIR, 'a-900.mock.json')]);
  assert.deepEqual(readdirSync(dir).sort(), ['a-1000.mock.json', 'b-3000.mock.json']);
});

test('removeOrphans keeps a fixture another current contract still uses, even when this test owns it', () => {
  const root = project(TYPES);
  const dir = join(root, GENERATED_DIR);
  mkdirSync(dir, { recursive: true });
  // posts and comments tests both mock GET /posts with { items: 100, seed: 42 }: one shared file, owned by posts
  writeFileSync(join(dir, 'shared.mock.json'), JSON.stringify({ meta: { route: 'GET /posts', input: 'Post', hash: 'aaa', options: { items: 100, seed: 42 }, owner: 'posts' }, data: [] }));
  const inUse = new Set([fixtureKey('GET /posts', 'aaa'), fixtureKey('GET /posts', 'bbb')]);
  // posts changes to 101 items (hash bbb): the shared file must stay for the comments test
  assert.deepEqual(removeOrphans(root, 'GET /posts', 'Post', { items: 101, seed: 42 }, 'bbb', 'posts', inUse), []);
  assert.ok(existsSync(join(dir, 'shared.mock.json')));
  // without the in-use set (old behaviour) it would be deleted
  assert.deepEqual(removeOrphans(root, 'GET /posts', 'Post', { items: 101, seed: 42 }, 'bbb', 'posts'), [join(GENERATED_DIR, 'shared.mock.json')]);
});

test('pruneFixtures removes fixtures no (route, hash) uses, keeps used + foreign files', () => {
  const root = project(TYPES);
  const dir = join(root, GENERATED_DIR);
  mkdirSync(dir, { recursive: true });
  const write = (name: string, route: string, hash: string) =>
    writeFileSync(join(dir, name), JSON.stringify({ meta: { route, hash }, data: [] }));
  write('used.mock.json', 'GET /users', 'aaa');
  write('stale-hash.mock.json', 'GET /users', 'zzz');
  write('stale-route.mock.json', 'GET /gone', 'aaa');
  writeFileSync(join(dir, 'broken.mock.json'), 'not json');
  writeFileSync(join(dir, 'notes.txt'), 'x');
  const removed = pruneFixtures(root, [{ route: 'GET /users', hash: 'aaa' }]);
  assert.deepEqual(removed, [join(GENERATED_DIR, 'stale-hash.mock.json'), join(GENERATED_DIR, 'stale-route.mock.json')]);
  assert.deepEqual(readdirSync(dir).sort(), ['broken.mock.json', 'notes.txt', 'used.mock.json']);
  assert.deepEqual(pruneFixtures(root, [{ route: 'GET /users', hash: 'aaa' }]), []);
});

test('pruneFixtures on a missing directory is a no-op', () => {
  assert.deepEqual(pruneFixtures(project(TYPES), []), []);
});

test('parseMocksArgs: files, --grep, --prune, and prune+filter refusal', () => {
  assert.deepEqual(parseMocksArgs([]), { files: [], prune: false });
  assert.deepEqual(parseMocksArgs(['a.perf.ts', '--grep', 'stress']), { files: ['a.perf.ts'], grep: 'stress', prune: false });
  assert.deepEqual(parseMocksArgs(['--grep=x']), { files: [], grep: 'x', prune: false });
  assert.deepEqual(parseMocksArgs(['--prune']), { files: [], prune: true });
  assert.match(String(parseMocksArgs(['--prune', '--grep', 'x'])), /cannot be combined/);
  assert.match(String(parseMocksArgs(['--prune', 'a.perf.ts'])), /cannot be combined/);
  assert.match(String(parseMocksArgs(['--grep'])), /needs a title/);
  assert.match(String(parseMocksArgs(['--nope'])), /unknown option/);
});
