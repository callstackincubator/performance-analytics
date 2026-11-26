import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PerfBundle } from './contract.ts';
import { startPerfMocking, type PerfMockingOptions } from './index.ts';

const BASE = 'https://api.example.test';
const AUTH = 'https://auth.example.test';
const CDN = 'https://cdn.example.test';

/** Stand-in for RN's XMLHttpRequest: an EventTarget whose real send would hit the network. */
class FakeXHR extends EventTarget {
  readyState = 0;
  status = 0;
  responseText = '';
  response: unknown = '';
  responseType = '';
  onload: (() => void) | null = null;
  static realSends: string[] = [];
  private url = '';
  open(_method: string, url: string) {
    this.url = url;
    this.readyState = 1;
  }
  send() {
    FakeXHR.realSends.push(this.url);
    this.status = 200;
    this.responseText = 'real';
    queueMicrotask(() => {
      this.dispatchEvent(new Event('loadend'));
    });
  }
  abort() {}
}

const bundleOf = (contracts: Record<string, Record<string, unknown>>): PerfBundle => {
  const out: PerfBundle = { contracts: {}, bodies: {} };
  for (const [test, routes] of Object.entries(contracts)) {
    out.contracts[test] = {};
    for (const [route, body] of Object.entries(routes)) {
      const text = JSON.stringify(body);
      const id = `f${Object.keys(out.bodies).length}`;
      const existing = Object.entries(out.bodies).find(([, t]) => t === text)?.[0];
      out.bodies[existing ?? id] = text;
      out.contracts[test][route] = existing ?? id;
    }
  }
  return out;
};

type Fn = (ctx: { warns: string[]; realFetches: string[]; handle: ReturnType<typeof startPerfMocking> }) => Promise<void>;

/** Runs `fn` with the interceptor installed over a recording fetch; every real network call is listed in `realFetches`. */
async function withMocking(opts: Omit<PerfMockingOptions, 'bundle'> & { bundle: PerfBundle }, fn: Fn) {
  const warns: string[] = [];
  const realWarn = console.warn;
  console.warn = (...a: unknown[]) => void warns.push(a.join(' '));
  const realFetchFn = globalThis.fetch;
  const realXhr = (globalThis as any).XMLHttpRequest;
  const realFetches: string[] = [];
  globalThis.fetch = (async (input: any) => {
    realFetches.push(String(input?.url ?? input));
    return new Response('real');
  }) as typeof fetch;
  (globalThis as any).XMLHttpRequest = FakeXHR;
  FakeXHR.realSends = [];
  const handle = startPerfMocking(opts);
  try {
    await handle.ready;
    await fn({ warns, realFetches, handle });
  } finally {
    handle();
    globalThis.fetch = realFetchFn;
    (globalThis as any).XMLHttpRequest = realXhr;
    console.warn = realWarn;
  }
}

function xhr(method: string, url: string, responseType = ''): Promise<FakeXHR> {
  const x = new FakeXHR();
  x.responseType = responseType;
  return new Promise((resolve) => {
    x.addEventListener('loadend', () => resolve(x));
    x.open(method, url);
    x.send();
  });
}

const TWO = bundleOf({
  posts: { 'GET default:/posts': [{ id: 'p' }] },
  comments: { 'GET default:/posts': [{ id: 'c' }, { id: 'c2' }] },
});

test('each contract id sees its own body for the same route (fetch and XHR), with no host request', async () => {
  for (const [id, expected] of [['posts', [{ id: 'p' }]], ['comments', [{ id: 'c' }, { id: 'c2' }]]] as const) {
    await withMocking({ bundle: TWO, origins: { default: BASE }, contractId: () => id }, async ({ realFetches, handle, warns }) => {
      assert.equal(handle.contract(), id);
      assert.deepEqual(await (await fetch(`${BASE}/posts`)).json(), expected);
      const x = await xhr('GET', `${BASE}/posts`, 'json');
      assert.deepEqual(x.response, expected);
      assert.deepEqual(realFetches, []);
      assert.deepEqual(FakeXHR.realSends, []);
      assert.deepEqual(warns, []);
    });
  }
});

test('Android path: the async contract read is awaited before the first request is served', async () => {
  let release!: (id: string) => void;
  const read = new Promise<string>((r) => (release = r));
  const warns: string[] = [];
  const realWarn = console.warn;
  console.warn = (...a: unknown[]) => void warns.push(a.join(' '));
  const handle = startPerfMocking({ bundle: TWO, origins: { default: BASE }, contractId: () => read });
  try {
    assert.equal(handle.isReady(), false);
    const order: string[] = [];
    const first = fetch(`${BASE}/posts`).then(async (r) => {
      order.push('served');
      return r.json();
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(order, [], 'nothing is served while the contract is unknown');
    assert.deepEqual(warns, [], 'no no-id warning while waiting');
    release('comments');
    assert.deepEqual(await first, [{ id: 'c' }, { id: 'c2' }]);
    assert.equal(handle.isReady(), true);
    assert.equal(handle.contract(), 'comments');
    assert.deepEqual(warns, []);
  } finally {
    handle();
    console.warn = realWarn;
  }
});

test('Android path: a failing reader falls back to no contract: the request errors instead of hanging', async () => {
  await withMocking({ bundle: TWO, origins: { default: BASE }, contractId: () => Promise.reject(new Error('boom')) }, async () => {
    await assert.rejects(fetch(`${BASE}/posts`), /no PERF_CONTRACT was selected/);
  });
});

test('no id: a request to a mocked origin fails loudly (fetch rejects, XHR errors), even when every test agrees; nothing is served or sent', async () => {
  const b = bundleOf({ a: { 'GET default:/x': [1] }, b: { 'GET default:/x': [1] } });
  const realError = console.error;
  const errors: string[] = [];
  console.error = (...a: unknown[]) => void errors.push(a.join(' '));
  try {
    await withMocking({ bundle: b, origins: { default: BASE }, contractId: () => undefined }, async ({ realFetches }) => {
      await assert.rejects(fetch(`${BASE}/x`), (e: Error) => /no PERF_CONTRACT was selected/.test(e.message) && /GET https:\/\/api\.example\.test\/x/.test(e.message) && /perfkit-cli run/.test(e.message));
      const x = new FakeXHR();
      await new Promise<void>((resolve) => {
        x.addEventListener('loadend', () => resolve());
        x.open('GET', `${BASE}/x`);
        x.send();
      });
      assert.equal(x.status, 0);
      assert.equal(x.readyState, 4);
      assert.match(errors.join('\n'), /no PERF_CONTRACT was selected/);
      assert.deepEqual(realFetches, []);
      assert.deepEqual(FakeXHR.realSends, []);
      // other origins are blocked as always
      assert.equal((await fetch('https://other.example.test/x')).status, 503);
    });
  } finally {
    console.error = realError;
  }
});

test('unknown id: nothing is served, the warning lists the known ids', async () => {
  await withMocking({ bundle: TWO, origins: { default: BASE }, contractId: () => 'nope' }, async ({ warns }) => {
    assert.equal((await fetch(`${BASE}/posts`)).status, 503);
    assert.match(warns[0], /contract 'nope' is not in the bundle \(have: posts \| comments\)/);
  });
});

test('a route the active contract does not mock follows unmocked', async () => {
  const b = bundleOf({ a: { 'GET default:/x': [1] }, b: { 'GET default:/y': [2] } });
  await withMocking({ bundle: b, origins: { default: BASE }, contractId: () => 'a' }, async ({ warns }) => {
    assert.equal((await fetch(`${BASE}/y`)).status, 503);
    assert.match(warns.join('\n'), /no mock for GET default:\/y in contract 'a'/);
  });
});

test('missing or malformed bundle is an error', () => {
  assert.throws(() => startPerfMocking({ origins: { default: BASE } } as any), /pass the bundle/);
  assert.throws(() => startPerfMocking({ bundle: {} as any, origins: { default: BASE } }), /pass the bundle/);
});

test('origins: aliases, default origin, literal origin, normalised URLs', async () => {
  const b = bundleOf({ t: { 'GET default:/posts': [1, 2], 'GET auth:/session': { ok: true }, [`GET ${CDN}/feed`]: ['f'] } });
  await withMocking({ bundle: b, origins: { default: BASE, auth: AUTH }, contractId: () => 't' }, async ({ warns }) => {
    assert.deepEqual(await (await fetch(`${BASE}/posts?page=2#top`)).json(), [1, 2]);
    assert.deepEqual(await (await fetch(`HTTPS://AUTH.Example.test:443/session`)).json(), { ok: true });
    assert.deepEqual(await (await fetch(`${CDN}/feed`)).json(), ['f']);
    assert.deepEqual((await xhr('GET', `${AUTH}/session`, 'json')).response, { ok: true });
    assert.deepEqual(warns, []);
  });
});

test('origins: longest origin prefix wins', async () => {
  const b = bundleOf({ t: { 'GET default:/v2/x': 'default', 'GET v2:/x': 'v2' } });
  await withMocking({ bundle: b, origins: { default: BASE, v2: `${BASE}/v2` }, contractId: () => 't' }, async () => {
    assert.equal(await (await fetch(`${BASE}/v2/x`)).json(), 'v2');
  });
});

test('path params: one segment, exact route wins', async () => {
  const b = bundleOf({ t: { 'GET default:/posts/:id': 'param', 'GET default:/posts/new': 'exact' } });
  await withMocking({ bundle: b, origins: { default: BASE }, contractId: () => 't' }, async () => {
    assert.equal(await (await fetch(`${BASE}/posts/42`)).json(), 'param');
    assert.equal(await (await fetch(`${BASE}/posts/new`)).json(), 'exact');
    assert.equal((await fetch(`${BASE}/posts/42/comments`)).status, 503);
    assert.equal((await fetch(`${BASE}/posts/`)).status, 503);
  });
});

test('other http(s) origins are blocked with 503 (fetch and XHR), warned once per origin; non-http(s) URLs pass', async () => {
  const b = bundleOf({ t: { 'GET default:/a': 1 } });
  await withMocking({ bundle: b, origins: { default: BASE }, contractId: () => 't' }, async ({ warns, realFetches }) => {
    assert.equal((await fetch('https://other.example.test/x')).status, 503);
    assert.equal((await fetch('https://other.example.test/x2')).status, 503);
    assert.equal((await fetch('http://localhost:1/y')).status, 503);
    assert.equal((await xhr('GET', 'https://other.example.test/z')).status, 503);
    assert.equal(await (await fetch('/relative')).text(), 'real');
    assert.deepEqual(realFetches, ['/relative']);
    assert.deepEqual(FakeXHR.realSends, []);
    assert.equal(warns.filter((w) => /unmocked origin https:\/\/other\.example\.test/.test(w)).length, 1);
    assert.equal(warns.filter((w) => /unmocked origin http:\/\/localhost:1/.test(w)).length, 1);
  });
});

test('a listed origin route the contract does not mock is blocked with 503 (fetch and XHR), warned once', async () => {
  const b = bundleOf({ t: { 'GET default:/a': 1 } });
  await withMocking({ bundle: b, origins: { default: BASE }, contractId: () => 't' }, async ({ warns, realFetches }) => {
    assert.equal((await fetch(`${BASE}/nope`)).status, 503);
    assert.equal((await xhr('GET', `${BASE}/nope`)).status, 503);
    assert.deepEqual(realFetches, []);
    assert.deepEqual(FakeXHR.realSends, []);
    assert.equal(warns.filter((w) => /no mock for GET default:\/nope/.test(w)).length, 1);
  });
});

test('the removed unmocked option is rejected', () => {
  assert.throws(() => startPerfMocking({ bundle: bundleOf({ t: {} }), origins: { default: BASE }, unmocked: 'warn' } as any), /unmocked option is gone/);
});

test('warns when a bundled contract mocks an alias the app did not declare', async () => {
  const b = bundleOf({ t: { 'GET nope:/a': 1 } });
  await withMocking({ bundle: b, origins: { default: BASE }, contractId: () => 't' }, async ({ warns }) => {
    assert.equal(warns.length, 1);
    assert.match(warns[0], /alias 'nope'/);
  });
});

test('baseUrl + origins.default together is an error; bad alias is an error', () => {
  const b = bundleOf({ t: {} });
  assert.throws(() => startPerfMocking({ bundle: b, baseUrl: BASE, origins: { default: BASE } }), /either baseUrl or origins/);
  assert.throws(() => startPerfMocking({ bundle: b, origins: { '1x': BASE } }), /alias/);
});
