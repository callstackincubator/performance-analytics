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
  assert.throws(() => startPerfMocking({ bundle: bundleOf({ t: {} }), origins: { default: BASE }, unmocked: 'warn' } as any), /no unmocked option here.*perf\.network/);
});

/** `bundleOf` plus per-test policies. */
const withPolicy = (b: PerfBundle, unmocked: PerfBundle['unmocked']): PerfBundle => ({ ...b, unmocked });
const marks = () => performance.getEntriesByType('mark').map((e) => e.name).filter((n) => n.startsWith('perfkit.unmocked.'));

test('passthrough: unmocked requests (other origin, unmocked route) reach the real network over fetch and XHR, mocked ones still do not', async () => {
  const b = withPolicy(bundleOf({ t: { 'GET default:/a': { ok: 1 } } }), { t: 'passthrough' });
  await withMocking({ bundle: b, origins: { default: BASE }, contractId: () => 't' }, async ({ warns, realFetches, handle }) => {
    assert.deepEqual(await (await fetch(`${BASE}/a`)).json(), { ok: 1 });
    assert.equal(await (await fetch('https://other.example.test/x')).text(), 'real');
    assert.equal(await (await fetch(`${BASE}/nope?page=2`)).text(), 'real');
    assert.equal((await xhr('GET', 'https://other.example.test/z')).responseText, 'real');
    assert.equal((await xhr('GET', `${BASE}/nope2`)).responseText, 'real');
    assert.deepEqual(realFetches, ['https://other.example.test/x', `${BASE}/nope?page=2`]);
    assert.deepEqual(FakeXHR.realSends, ['https://other.example.test/z', `${BASE}/nope2`]);
    assert.ok(warns.some((w) => /passing it through to the real network/.test(w)));
    // every one recorded, with the query dropped and an end once it settled
    const rec = handle.unmocked();
    assert.deepEqual(rec.map((r) => [r.method, r.url, r.policy]), [
      ['GET', 'https://other.example.test/x', 'passthrough'],
      ['GET', `${BASE}/nope`, 'passthrough'],
      ['GET', 'https://other.example.test/z', 'passthrough'],
      ['GET', `${BASE}/nope2`, 'passthrough'],
    ]);
    assert.ok(rec.every((r) => typeof r.endMs === 'number' && r.endMs >= r.startMs));
  });
});

test('block (the default) records every unmocked request too, and marks start and end for the lab stream', async () => {
  const before = marks().length;
  const b = bundleOf({ t: { 'GET default:/a': 1 } });
  await withMocking({ bundle: b, origins: { default: BASE }, contractId: () => 't' }, async ({ realFetches, handle }) => {
    assert.equal((await fetch('https://other.example.test/x?token=secret')).status, 503);
    assert.equal((await xhr('POST', `${BASE}/nope`)).status, 503);
    assert.deepEqual(realFetches, []);
    assert.deepEqual(FakeXHR.realSends, []);
    const rec = handle.unmocked();
    assert.deepEqual(rec.map((r) => [r.method, r.url, r.policy]), [['GET', 'https://other.example.test/x', 'block'], ['POST', `${BASE}/nope`, 'block']]);
    assert.ok(rec.every((r) => r.endMs !== undefined));
    const added = marks().slice(before);
    assert.deepEqual(added, [
      `perfkit.unmocked.start#${rec[0].id} block GET https://other.example.test/x`,
      `perfkit.unmocked.end#${rec[0].id}`,
      `perfkit.unmocked.start#${rec[1].id} block POST ${BASE}/nope`,
      `perfkit.unmocked.end#${rec[1].id}`,
    ]);
    assert.ok(added.every((n) => !n.includes('secret')), 'the query string never leaves the app');
  });
});

test('passthrough on Android: the policy waits for the async contract read', async () => {
  const b = withPolicy(bundleOf({ t: {} }), { t: 'passthrough' });
  let release!: (id: string) => void;
  const read = new Promise<string>((r) => (release = r));
  const realWarn = console.warn;
  console.warn = () => {};
  const realFetchFn = globalThis.fetch;
  const real: string[] = [];
  globalThis.fetch = (async (i: any) => (real.push(String(i)), new Response('real'))) as typeof fetch;
  const handle = startPerfMocking({ bundle: b, origins: { default: BASE }, contractId: () => read });
  try {
    const p = fetch('https://other.example.test/x');
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(real, [], 'nothing is decided, blocked or sent while the contract is unknown');
    release('t');
    assert.equal(await (await p).text(), 'real');
    assert.deepEqual(real, ['https://other.example.test/x']);
  } finally {
    handle();
    globalThis.fetch = realFetchFn;
    console.warn = realWarn;
  }
});

test('passthrough is per test: another contract in the same bundle still blocks', async () => {
  const b = withPolicy(bundleOf({ loose: {}, strict: {} }), { loose: 'passthrough' });
  await withMocking({ bundle: b, origins: { default: BASE }, contractId: () => 'strict' }, async ({ realFetches }) => {
    assert.equal((await fetch('https://other.example.test/x')).status, 503);
    assert.deepEqual(realFetches, []);
  });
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

test('a served mock marks its route once for the lab stream; the interceptor says it is ready', async () => {
  const names = () => performance.getEntriesByType('mark').map((e) => e.name).filter((n) => n.startsWith('perfkit.mock.'));
  const before = names().length;
  const b = bundleOf({ t: { 'GET default:/a': { ok: 1 }, 'GET default:/never': 1 } });
  await withMocking({ bundle: b, origins: { default: BASE }, contractId: () => 't' }, async () => {
    await fetch(`${BASE}/a`);
    await fetch(`${BASE}/a`);
    await xhr('GET', `${BASE}/a`);
    assert.deepEqual(names().slice(before), ['perfkit.mock.ready', 'perfkit.mock.served GET default:/a']);
  });
});
