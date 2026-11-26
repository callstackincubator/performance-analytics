import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bundleRoutes, contractLink, noContractMessage, parseContractLink, selectContract, type PerfBundle } from './contract.ts';

const bundle: PerfBundle = {
  contracts: {
    posts: { 'GET default:/posts': 'a', 'GET default:/me': 'm' },
    'posts › comments, 200': { 'GET default:/posts': 'b', 'GET default:/me': 'm' },
  },
  bodies: { a: '[1]', b: '[2]', m: '{"me":1}' },
};

test('with an id: that contract only', () => {
  const s = selectContract(bundle, 'posts');
  assert.deepEqual([...s.routes], [['GET default:/posts', '[1]'], ['GET default:/me', '{"me":1}']]);
  assert.equal(s.problem, undefined);
  assert.equal(selectContract(bundle, 'posts › comments, 200').routes.get('GET default:/posts'), '[2]');
});

test('unknown id (including Object.prototype names): nothing served, problem names the known ids', () => {
  for (const id of ['nope', 'constructor', '__proto__']) {
    const s = selectContract(bundle, id);
    assert.equal(s.routes.size, 0);
    assert.match(s.problem!, new RegExp(`'${id}' is not in the bundle \\(have: posts \\| posts › comments, 200\\)`));
  }
});

test('no id: nothing is served, even when every test agrees on a route', () => {
  const same: PerfBundle = { contracts: { a: { 'GET default:/x': 'a' }, b: { 'GET default:/x': 'a' } }, bodies: { a: '1' } };
  assert.equal(selectContract(same, undefined).routes.size, 0);
  assert.equal(selectContract({ contracts: { a: { 'GET default:/x': 'a' } }, bodies: { a: '1' } }, undefined).routes.size, 0);
});

test('noContractMessage names the request and how a contract is selected', () => {
  const m = noContractMessage('GET https://api.x/y');
  assert.match(m, /GET https:\/\/api\.x\/y/);
  assert.match(m, /-PERF_CONTRACT/);
  assert.match(m, /perf:\/\/contract\//);
});

test('contract link round trip; foreign links are ignored', () => {
  const id = 'posts › comments, 100 & 200 (50%)';
  assert.equal(parseContractLink(contractLink(id)), id);
  assert.equal(parseContractLink('myapp://orders/42'), undefined);
  assert.equal(parseContractLink('perf://contract/'), undefined);
  assert.equal(parseContractLink(null), undefined);
});

test('bundleRoutes unions every contract', () => {
  assert.deepEqual([...bundleRoutes(bundle)].sort(), ['GET default:/me', 'GET default:/posts']);
});
