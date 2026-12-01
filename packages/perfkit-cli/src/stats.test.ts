import assert from 'node:assert/strict';
import test from 'node:test';
import { bootstrapDelta, flatten, mulberry32 } from './stats.ts';

/** n launches of k iterations around `center`, with launch-level offset and iteration noise from a seeded generator. */
const launches = (seed: number, n: number, k: number, center: number, launchSd: number, iterSd: number): number[][] => {
  const r = mulberry32(seed);
  const gauss = () => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
  return Array.from({ length: n }, () => {
    const off = gauss() * launchSd;
    return Array.from({ length: k }, () => center + off + gauss() * iterSd);
  });
};

test('the PRNG is deterministic and in [0, 1)', () => {
  const a = mulberry32(7);
  const b = mulberry32(7);
  for (let i = 0; i < 50; i++) {
    const x = a();
    assert.equal(x, b());
    assert.ok(x >= 0 && x < 1);
  }
});

test('a clear 20% shift has an interval above zero', () => {
  const ci = bootstrapDelta(launches(1, 4, 10, 100, 1, 3), launches(2, 4, 10, 120, 1, 3), 50)!;
  assert.ok(ci.lo > 0, `lo ${ci.lo}`);
  assert.ok(ci.lo < 20 && ci.hi > 20 - 8);
});

test('identical distributions: the interval contains zero', () => {
  const ci = bootstrapDelta(launches(3, 4, 10, 100, 1, 3), launches(4, 4, 10, 100, 1, 3), 50)!;
  assert.ok(ci.lo < 0 && ci.hi > 0, `${ci.lo}..${ci.hi}`);
});

test('launch-to-launch drift widens the interval compared with treating iterations as independent', () => {
  // each launch is tight but launches sit far apart: pooled iterations would look precise, the launch-aware interval is wide
  const base = [[100, 100, 100, 100], [110, 110, 110, 110], [100, 100, 100, 100], [110, 110, 110, 110]];
  const head = [[104, 104, 104, 104], [114, 114, 114, 114], [104, 104, 104, 104], [114, 114, 114, 114]];
  const ci = bootstrapDelta(base, head, 50)!;
  assert.ok(ci.hi - ci.lo > 5, `width ${ci.hi - ci.lo}`);
});

test('same samples, same interval', () => {
  const b = launches(5, 3, 8, 50, 2, 2);
  const h = launches(6, 3, 8, 55, 2, 2);
  assert.deepEqual(bootstrapDelta(b, h, 95), bootstrapDelta(b, h, 95));
  assert.notDeepEqual(bootstrapDelta(b, h, 95, { seed: 1 }), bootstrapDelta(b, h, 95, { seed: 2 }));
});

test('absolute mode reports the change in the metric unit; relative mode needs a non-zero base', () => {
  const b = [[0, 0, 0], [0, 0, 0]];
  const h = [[5, 5, 5], [5, 5, 5]];
  assert.equal(bootstrapDelta(b, h, 50), null);
  assert.deepEqual(bootstrapDelta(b, h, 50, { relative: false }), { lo: 5, hi: 5 });
});

test('no samples: no interval', () => {
  assert.equal(bootstrapDelta([], [[1]], 50), null);
  assert.deepEqual(flatten([[1, 2], [3]]), [1, 2, 3]);
});

test('false positive rate of the p50 interval on unchanged data stays small', () => {
  // 40 trials of two draws from the same distribution; a 95% interval should exclude zero rarely (allowing for the small-n bootstrap)
  let excluded = 0;
  for (let t = 0; t < 40; t++) {
    const ci = bootstrapDelta(launches(100 + t, 4, 10, 100, 2, 4), launches(500 + t, 4, 10, 100, 2, 4), 50, { resamples: 400 })!;
    if (ci.lo > 0 || ci.hi < 0) excluded++;
  }
  assert.ok(excluded <= 8, `${excluded}/40 intervals excluded zero`);
});
