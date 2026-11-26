import test from 'node:test';
import assert from 'node:assert/strict';
import { describeErrorReply } from './ios.ts';

test('describeErrorReply decodes the hex reason after an error code', () => {
  const hex = Buffer.from('process is not debuggable').toString('hex');
  assert.equal(describeErrorReply(`E96;${hex}`), 'E96: process is not debuggable');
});
test('describeErrorReply passes a bare code through', () => {
  assert.equal(describeErrorReply('E96'), 'E96');
});
test('describeErrorReply replaces control bytes', () => {
  assert.equal(describeErrorReply(`E01;${Buffer.from('a\nb').toString('hex')}`), 'E01: a?b');
});
