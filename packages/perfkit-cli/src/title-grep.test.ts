import assert from 'node:assert/strict';
import { test } from 'node:test';
import { escapeRegExp, titleGrepArgs, titlePattern } from './title-grep.ts';

/** What e2e does with one `--grep` value: bare source, case-sensitive, tested against describe titles + title joined by spaces. */
const matches = (pattern: string, ...titlePath: string[]) => new RegExp(pattern).test(titlePath.join(' '));
const t = (title: string, file = 'a.perf.ts') => ({ title, file });

test('escaping makes every regex metacharacter literal', () => {
  const title = 'list (v2) [fast] a.b* c+d? ^x$ {1} | \\ /';
  assert.ok(matches(titlePattern(title), title));
  assert.ok(!matches(titlePattern('a.b'), 'aXb'));
  assert.equal(escapeRegExp('a.b'), 'a\\.b');
});

test('anchored: open feed does not match open feed v2 or v2 open feed', () => {
  const p = titlePattern('open feed');
  assert.ok(matches(p, 'open feed'));
  assert.ok(!matches(p, 'open feed v2'));
  assert.ok(!matches(p, 'reopen feed'));
  assert.ok(!matches(p, 'v2 open feed'));
});

test('describe titles are part of the pattern, and a run i/n describe is allowed before the test title', () => {
  const p = titlePattern('posts › posts screen, 100 posts');
  assert.ok(matches(p, 'posts', 'posts screen, 100 posts'));
  assert.ok(matches(p, 'posts', 'run 2/5', 'posts screen, 100 posts'));
  assert.ok(!matches(p, 'other', 'posts screen, 100 posts'));
  assert.ok(!matches(p, 'posts screen, 100 posts'));
  assert.ok(matches(titlePattern('home'), 'run 1/3', 'home'));
});

test('a pattern never starts with / so e2e does not read it as /pattern/flags', () => {
  assert.ok(titlePattern('/weird').startsWith('^'));
});

test('file names only, or every test of the file selected: no grep', () => {
  const all = [t('a'), t('b'), t('c', 'b.perf.ts')];
  assert.deepEqual(titleGrepArgs(all, [all[0], all[1]]), []);
  assert.deepEqual(titleGrepArgs(all, all), []);
});

test('a subset of a file: one --grep per selected test, several titles joined as repeated flags', () => {
  const all = [t('a'), t('b'), t('c')];
  assert.deepEqual(titleGrepArgs(all, [all[0], all[2]]), ['--grep', titlePattern('a'), '--grep', titlePattern('c')]);
});

test('one partly selected file: the fully selected file still gets its patterns (--grep applies to the whole run)', () => {
  const all = [t('a'), t('b'), t('c', 'b.perf.ts')];
  assert.deepEqual(titleGrepArgs(all, [all[0], all[2]]), ['--grep', titlePattern('a'), '--grep', titlePattern('c')]);
});
