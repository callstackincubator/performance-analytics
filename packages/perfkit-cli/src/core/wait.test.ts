import { test } from 'node:test';
import assert from 'node:assert/strict';
import { remainingMs } from './wait.ts';

test('remainingMs is the time left of the budget, never negative', () => {
  assert.equal(remainingMs(1000, 500, 1200), 300);
  assert.equal(remainingMs(1000, 500, 1500), 0);
  assert.equal(remainingMs(1000, 500, 2000), 0);
});
