import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canonicalRoute, classifyUrl, findRoute, normalizeOrigin, normalizeUrl, parseRoute } from './route.ts';

test('route forms canonicalise to METHOD alias:/path', () => {
  assert.equal(canonicalRoute('GET /posts'), 'GET default:/posts');
  assert.equal(canonicalRoute('GET api:/posts'), 'GET api:/posts');
  assert.equal(canonicalRoute('GET https://CDN.example.com:443/feed'), 'GET https://cdn.example.com/feed');
  assert.equal(canonicalRoute('GET https://cdn.example.com'), 'GET https://cdn.example.com/');
  assert.equal(canonicalRoute('GET api:/posts/:id'), 'GET api:/posts/:id');
});

test('invalid routes are rejected', () => {
  for (const r of ['posts', 'GET posts', 'get /posts', 'GET /posts?x=1', 'GET /a b', 'GET 1x:/posts', 'GET api:posts', 'GET https://', 'GET']) {
    assert.equal(parseRoute(r), undefined, r);
  }
});

test('normalizeUrl: lowercase scheme+host, default port dropped, hash and query stripped', () => {
  assert.deepEqual(normalizeUrl('HTTPS://API.Example.COM:443/Posts?a=1#x'), { origin: 'https://api.example.com', path: '/Posts' });
  assert.deepEqual(normalizeUrl('http://localhost:8080'), { origin: 'http://localhost:8080', path: '/' });
  assert.deepEqual(normalizeUrl('http://a.com:80/x'), { origin: 'http://a.com', path: '/x' });
  assert.deepEqual(normalizeUrl('https://a.com:80/x'), { origin: 'https://a.com:80', path: '/x' });
  assert.deepEqual(normalizeUrl('https://a.com?q=1'), { origin: 'https://a.com', path: '/' });
  assert.equal(normalizeUrl('/relative'), undefined);
  assert.equal(normalizeOrigin('https://X.com/v1/'), 'https://x.com/v1');
});

const origins: Array<[string, string]> = [['default', 'https://api.example.com'], ['v2', 'https://api.example.com/v2'], ['auth', 'https://auth.example.com']];
const lit = new Set(['https://cdn.example.com']);

test('classifyUrl: longest origin prefix wins; boundary respected', () => {
  const c = (u: string) => classifyUrl('get', u, origins, lit) as any;
  assert.equal(c('https://api.example.com/v2/x?q=1').route, 'GET v2:/x');
  assert.equal(c('https://api.example.com/v20/x').route, 'GET default:/v20/x');
  assert.equal(c('https://api.example.com').route, 'GET default:/');
  assert.equal(c('https://AUTH.example.com:443/s#h').route, 'GET auth:/s');
  assert.equal(c('https://cdn.example.com/feed').route, 'GET https://cdn.example.com/feed');
  assert.deepEqual(c('https://evil.example.com/x'), { kind: 'other', origin: 'https://evil.example.com' });
  assert.deepEqual(c('https://api.example.com.evil.com/x').kind, 'other');
  assert.deepEqual(c('/relative'), { kind: 'other' });
});

test('findRoute: exact beats param; param is one non-empty segment; most literal segments wins', () => {
  const keys = ['GET api:/posts/:id', 'GET api:/posts/new', 'GET api:/posts/:id/comments', 'GET api:/:a/:b/comments', 'POST api:/posts/:id'];
  assert.equal(findRoute(keys, 'GET api:/posts/new'), 'GET api:/posts/new');
  assert.equal(findRoute(keys, 'GET api:/posts/7'), 'GET api:/posts/:id');
  assert.equal(findRoute(keys, 'GET api:/posts/7/comments'), 'GET api:/posts/:id/comments');
  assert.equal(findRoute(keys, 'GET api:/x/7/comments'), 'GET api:/:a/:b/comments');
  assert.equal(findRoute(keys, 'GET api:/posts/'), undefined);
  assert.equal(findRoute(keys, 'GET api:/posts/7/8'), undefined);
  assert.equal(findRoute(keys, 'PUT api:/posts/7'), undefined);
  assert.equal(findRoute(keys, 'GET other:/posts/7'), undefined);
});
