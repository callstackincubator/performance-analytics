import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isProjectTs } from './ts-esm.ts';

test('isProjectTs: project .ts files only, not node_modules or other extensions', () => {
  assert.equal(isProjectTs('file:///app/perf.config.ts'), true);
  assert.equal(isProjectTs('file:///app/performance/posts.perf.ts'), true);
  assert.equal(isProjectTs('file:///app/node_modules/x/index.ts'), false);
  assert.equal(isProjectTs('file:///app/babel.config.js'), false);
  assert.equal(isProjectTs('file:///app/a.mts'), false);
  assert.equal(isProjectTs('node:fs'), false);
});
