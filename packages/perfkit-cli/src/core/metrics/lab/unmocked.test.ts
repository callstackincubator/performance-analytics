import assert from 'node:assert/strict';
import { test } from 'node:test';
import { networkWarnings, type NetworkRecord } from '../../../report.ts';
import type { LabEvent } from './ingest.ts';
import { canonicalRoute } from '../../../native/route.ts';
import { describeUnmocked, servedMocks, unmockedInWindow, unmockedRequests, unservedMocks } from './unmocked.ts';

// device time tm = host time at - 1000, one epoch
const ev = (name: string, at: number, epoch = 1): LabEvent => ({ name, kind: 'mark', tm: at - 1000, at, epoch });
const start = (id: number, at: number, policy = 'passthrough', url = 'https://x.test/a') => ev(`perfkit.unmocked.start#${id} ${policy} GET ${url}`, at);
const end = (id: number, at: number) => ev(`perfkit.unmocked.end#${id}`, at);

test('unmockedRequests pairs start and end marks and ignores other events', () => {
  const r = unmockedRequests([end(1, 1500), ev('app.fcp', 900), start(1, 1000), start(2, 2000, 'block', 'https://y.test/b')]);
  assert.deepEqual(r.map((x) => [x.id, x.method, x.url, x.policy, x.startAt, x.endAt]), [
    [1, 'GET', 'https://x.test/a', 'passthrough', 1000, 1500],
    [2, 'GET', 'https://y.test/b', 'block', 2000, undefined],
  ]);
  assert.equal(r[0].endTm! - r[0].startTm, 500);
});

test('an end from another app launch (epoch) never closes a request of this one', () => {
  const r = unmockedRequests([start(1, 1000), ev('perfkit.unmocked.end#1', 1200, 2)]);
  assert.equal(r[0].endAt, undefined);
});

test('window membership: started inside, in flight across the start, still open; not before it settled or after it ended', () => {
  const reqs = unmockedRequests([
    start(1, 100), end(1, 200), //                 settled before the window
    start(2, 900), end(2, 1100), //                started before, in flight at t0
    start(3, 1200), end(3, 1250), //               started inside
    start(4, 1900), //                             started inside, never finished
    start(5, 2100), end(5, 2200), //               started after the window
    start(6, 300), //                              never finished, started long before: still in flight
  ]);
  const hits = unmockedInWindow(reqs, 1000, 2000);
  assert.deepEqual(hits.map((h) => [h.url, h.startedInside, h.inFlightMs]), [
    ['https://x.test/a', false, undefined], // oldest first: #6, open since long before
    ['https://x.test/a', false, 200],
    ['https://x.test/a', true, 50],
    ['https://x.test/a', true, undefined],
  ]);
  assert.match(describeUnmocked(hits[1]), /GET https:\/\/x\.test\/a \(passthrough, 200 ms, started before the window\)/);
  assert.match(describeUnmocked(hits[3]), /still in flight/);
  assert.deepEqual(unmockedInWindow(unmockedRequests([start(1, 100), end(1, 200)]), 1000, 2000), []);
});

test('networkWarnings: only when an unmocked request touched a measured window; the effect depends on the policy', () => {
  const req = (policy: 'block' | 'passthrough', inMeasuredWindow: boolean) => ({ time: 't', method: 'GET', url: 'https://x.test/a', policy, inMeasuredWindow });
  const n = (requests: NetworkRecord['requests'], flaggedIterations: number, unmocked: NetworkRecord['unmocked'] = 'block'): NetworkRecord => ({ unmocked, requests, flaggedIterations });
  assert.deepEqual(networkWarnings(undefined), []);
  assert.deepEqual(networkWarnings(n([req('block', false)], 0)), []);
  const block = networkWarnings(n([req('block', true)], 2));
  assert.match(block[0], /1 unmocked request started or was in flight inside a measured window \(2 measured iterations\).*503/);
  assert.match(networkWarnings(n([req('passthrough', true), req('passthrough', true)], 1, 'passthrough'))[0], /2 unmocked requests.*real network time/);
});

test('servedMocks / unservedMocks: a declared mock with no served mark is flagged, but only when the build reports', () => {
  const declared = ['GET /items', 'GET auth:/me'];
  const events = [ev('perfkit.mock.ready', 10), ev('perfkit.mock.served GET default:/items', 20)];
  assert.deepEqual(servedMocks(events), { ready: true, served: new Set(['GET default:/items']) });
  assert.deepEqual(unservedMocks(events, declared, canonicalRoute), ['GET auth:/me']);
  assert.deepEqual(unservedMocks([ev('perfkit.mock.ready', 10)], declared, canonicalRoute), declared);
  // an older build never says ready: nothing can be concluded
  assert.deepEqual(unservedMocks([ev('app.fcp', 10)], declared, canonicalRoute), []);
});

test('the report warns about a declared mock that served nothing', () => {
  const n: NetworkRecord = { unmocked: 'block', requests: [], flaggedIterations: 0, unservedMocks: ['GET /items'] };
  const [w] = networkWarnings(n);
  assert.match(w, /1 declared mock served no request.*GET \/items.*API_BASE/);
  assert.deepEqual(networkWarnings({ ...n, unservedMocks: undefined }), []);
});
