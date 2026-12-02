import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertUniqueTitles, DuplicateTitlesError, duplicateTitlesProblem } from './duplicate-titles.ts';

test('same full title in two files is a problem naming both files', () => {
  const p = duplicateTitlesProblem([{ title: 'feed › open', file: 'a.perf.ts' }, { title: 'feed › open', file: 'b.perf.ts' }, { title: 'other', file: 'a.perf.ts' }]);
  assert.ok(p);
  assert.match(p, /"feed › open"\n {4}in: a\.perf\.ts, b\.perf\.ts/);
  assert.doesNotMatch(p, /other/);
});

test('same title twice in one file names the file with a count', () => {
  const p = duplicateTitlesProblem([{ title: 'open', file: 'a.perf.ts' }, { title: 'open', file: 'a.perf.ts' }]);
  assert.match(p!, /in: a\.perf\.ts \(2 times\)/);
});

test('a loop registering the same title counts', () => {
  const tests = [1, 2, 3].map(() => ({ title: 'scroll', file: 'loop.perf.ts' }));
  assert.match(duplicateTitlesProblem(tests)!, /"scroll"\n {4}in: loop\.perf\.ts \(3 times\)/);
});

test('same leaf title under different describes is fine', () => {
  assert.equal(duplicateTitlesProblem([{ title: 'a › open', file: 'a.perf.ts' }, { title: 'b › open', file: 'b.perf.ts' }, { title: 'open', file: 'c.perf.ts' }]), undefined);
});

test('comparison is exact (case and spacing matter)', () => {
  assert.equal(duplicateTitlesProblem([{ title: 'Open' }, { title: 'open' }, { title: 'open ' }]), undefined);
});

test('error text: each duplicate listed, rule and the fix hint', () => {
  const p = duplicateTitlesProblem([
    { title: 'x', file: 'a.perf.ts' }, { title: 'x', file: 'b.perf.ts' },
    { title: 'y', file: 'a.perf.ts' }, { title: 'y', file: 'c.perf.ts' },
  ])!;
  assert.match(p, /^2 perf test titles are used more than once:/);
  assert.match(p, /must be unique across performance\//);
  assert.match(p, /Rename one of them, or wrap it in a different perf\.describe/);
  assert.match(duplicateTitlesProblem([{ title: 'x' }, { title: 'x' }])!, /^1 perf test title is used more than once/);
});

test('assertUniqueTitles throws DuplicateTitlesError, and is silent when unique', () => {
  assert.throws(() => assertUniqueTitles([{ title: 'x' }, { title: 'x' }]), DuplicateTitlesError);
  assert.doesNotThrow(() => assertUniqueTitles([{ title: 'x' }, { title: 'y' }]));
});
