import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readContractAndHideLinks, type LinkingLike } from './linking.ts';

function fakeLinking(initial: string | null) {
  const listeners: Array<(e: { url: string }) => void> = [];
  const added: string[] = [];
  const linking: LinkingLike = {
    getInitialURL: async () => initial,
    addEventListener: (type, handler) => {
      added.push(type);
      if (type === 'url') listeners.push(handler);
      return { remove() {} };
    },
  };
  return { linking, listeners, added, emit: (url: string) => listeners.forEach((l) => l({ url })) };
}

test('reads the contract id, then getInitialURL gives the app null for perf:// URLs', async () => {
  const f = fakeLinking('perf://contract/a%20b');
  const r = readContractAndHideLinks(f.linking);
  assert.equal(await r.id, 'a b');
  assert.equal(await f.linking.getInitialURL!(), null);
});

test('the app\'s own initial URL passes through untouched, and no id is read from it', async () => {
  const f = fakeLinking('myapp://orders/42');
  const r = readContractAndHideLinks(f.linking);
  assert.equal(await r.id, undefined);
  assert.equal(await f.linking.getInitialURL!(), 'myapp://orders/42');
  const none = fakeLinking(null);
  assert.equal(await readContractAndHideLinks(none.linking).id, undefined);
  assert.equal(await none.linking.getInitialURL!(), null);
});

test("addEventListener('url') skips perf:// events, delivers the rest; other event types are untouched", () => {
  const f = fakeLinking(null);
  readContractAndHideLinks(f.linking);
  const got: string[] = [];
  f.linking.addEventListener!('url', (e) => void got.push(e.url));
  f.linking.addEventListener!('change', () => {});
  f.emit('perf://contract/x');
  f.emit('myapp://home');
  assert.deepEqual(got, ['myapp://home']);
  assert.deepEqual(f.added, ['url', 'change']);
});

test('a failing getInitialURL gives no id; restore puts the original functions back', async () => {
  const orig: LinkingLike = { getInitialURL: () => Promise.reject(new Error('x')), addEventListener: () => undefined };
  const getInitial = orig.getInitialURL;
  const add = orig.addEventListener;
  const r = readContractAndHideLinks(orig);
  assert.equal(await r.id, undefined);
  assert.notEqual(orig.getInitialURL, getInitial);
  r.restore();
  assert.equal(orig.getInitialURL, getInitial);
  assert.equal(orig.addEventListener, add);
});
