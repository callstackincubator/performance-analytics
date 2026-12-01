import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { wiringContent } from './init.ts';
import { findMockingFile, originProblems, parseOrigins } from './mocking-origins.ts';

const dirs: string[] = [];
const app = (files: Record<string, string>) => {
  const root = mkdtempSync(join(tmpdir(), 'perf-origins-'));
  dirs.push(root);
  for (const [f, c] of Object.entries(files)) {
    mkdirSync(dirname(join(root, f)), { recursive: true });
    writeFileSync(join(root, f), c);
  }
  return root;
};
process.on('exit', () => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const t = (...routes: string[]) => ({ mocks: Object.fromEntries(routes.map((r) => [r, {}])) });

test('the template with an empty API_BASE: default routes are flagged, other aliases (commented out) are flagged as missing', () => {
  const root = app({ 'src/api/mocking/index.ts': wiringContent('') });
  const p = originProblems(root, [t('GET /items', 'GET default:/other')]);
  assert.equal(p.length, 1);
  assert.match(p[0], /origin 'default' is empty.*2 mocked routes.*can never match.*API_BASE/);
  const q = originProblems(root, [t('GET auth:/me')]);
  assert.match(q[0], /no 'auth'/);
});

test('a set origin, and a literal-origin route, raise nothing', () => {
  const root = app({ 'src/api/mocking/index.ts': wiringContent('https://api.example.com') });
  assert.deepEqual(originProblems(root, [t('GET /items', 'GET https://other.test/x')]), []);
});

test('a TODO value is flagged; unreadable shapes (computed values, spreads, imports) are not', () => {
  const todo = app({ 'src/api/mocking/index.ts': 'startPerfMocking({ origins: { default: "TODO: set me", auth: "https://a.test" } });' });
  assert.match(originProblems(todo, [t('GET /x')])[0], /origin 'default' is a TODO/);
  const computed = app({ 'src/api/mocking/index.ts': 'import { BASE } from "../config";\nconst ORIGINS = { default: BASE, ...extra };\nstartPerfMocking({ origins: ORIGINS });' });
  assert.deepEqual(originProblems(computed, [t('GET /x', 'GET auth:/y')]), []);
  const envv = app({ 'src/api/mocking/index.ts': 'const API_BASE = process.env.API_URL;\nconst ORIGINS = { default: API_BASE };\nstartPerfMocking({ origins: ORIGINS });' });
  assert.deepEqual(originProblems(envv, [t('GET /x')]), []);
});

test('an origin constant resolves; comments and urls with // do not confuse the parse', () => {
  const src = 'const BASE = "https://api.test"; // "x"\nconst EMPTY = "";\nconst ORIGINS = { default: BASE, auth: EMPTY, /* c */ other: "https://o.test" };';
  const parsed = parseOrigins(src)!;
  assert.deepEqual(parsed.entries, [{ alias: 'default', value: 'https://api.test' }, { alias: 'auth', value: '' }, { alias: 'other', value: 'https://o.test' }]);
  assert.equal(parsed.complete, true);
});

test('the mocking file is found where init writes it, or by its startPerfMocking call; none, none flagged', () => {
  assert.equal(findMockingFile(app({ 'src/api/mocking/index.ts': 'x' })), 'src/api/mocking/index.ts');
  assert.equal(findMockingFile(app({ 'src/net/perf.ts': 'startPerfMocking({ origins: {} })' })), 'src/net/perf.ts');
  assert.deepEqual(originProblems(app({}), [t('GET /x')]), []);
  assert.deepEqual(originProblems(app({ 'src/api/mocking/index.ts': wiringContent('') }), []), []);
});
