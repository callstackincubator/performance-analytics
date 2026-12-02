import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { editContract, renderDiff, type TsApi, type CaptureTest, type EditPlan } from './budget-source.ts';

const ts = createRequire(import.meta.url)('typescript') as unknown as TsApi;
const IOS = { name: 'iPhone 17', kind: 'simulator' as const, os: 'iOS 26.0' };
const L = (cpu: [number, number]) => ({ cpu: { p50: cpu[0], p95: cpu[1] } });

/** site of the first occurrence of `needle` (line and column of its start, 1-based like a stack frame). */
const site = (src: string, needle: string, nth = 0) => {
  let at = -1;
  for (let i = 0; i <= nth; i++) at = src.indexOf(needle, at + 1);
  assert.ok(at >= 0, needle);
  const before = src.slice(0, at).split('\n');
  return { line: before.length, col: before[before.length - 1].length + 1 };
};
const plan = (src: string, caps: { title: string; at: string; nth?: number; limits: CaptureTest['limits']; reference?: CaptureTest['reference'] }[], allExtra: { title: string; at: string; nth?: number }[] = [], platform: 'ios' | 'android' = 'ios'): EditPlan => ({
  platform,
  captured: caps.map((c) => ({ title: c.title, site: site(src, c.at, c.nth), limits: c.limits, ...(c.reference ? { reference: c.reference } : {}) })),
  all: [...caps, ...allExtra].map((c) => ({ title: c.title, site: site(src, c.at, c.nth) })),
  comment: 'captured by test',
});
const ok = (r: ReturnType<typeof editContract>) => {
  assert.ok('text' in r, 'problems' in r ? r.problems.join('\n') : '');
  return r;
};

const NONE = `import { perf } from 'perfkit-cli';

// the home screen
perf('home', async () => {});
`;

test('no budgets: new budgets and perf.device go in the file scope before the first test, comments kept', () => {
  const r = ok(editContract(ts, NONE, plan(NONE, [{ title: 'home', at: "perf('home'", limits: { ...L([38, 44]), memory: { p50: 80, p95: 90 } }, reference: IOS }])));
  assert.equal(
    r.text,
    `import { perf } from 'perfkit-cli';

// captured by test
perf.budget('cpu', { ios: { p50: 38, p95: 44 } });
perf.budget('memory', { ios: { p50: 80, p95: 90 } });
perf.device({ ios: { name: 'iPhone 17', kind: 'simulator', os: 'iOS 26.0' } });

// the home screen
perf('home', async () => {});
`,
  );
});

test('no budgets, test inside a describe: written in that describe, indented, other tests untouched', () => {
  const src = `perf('other', async () => {});

perf.describe('posts', () => {
  perf('list', async () => {});
});
`;
  const r = ok(editContract(ts, src, plan(src, [{ title: 'posts › list', at: "perf('list'", limits: L([1, 2]), reference: IOS }], [{ title: 'other', at: "perf('other'" }])));
  assert.match(r.text, /perf\.describe\('posts', \(\) => \{\n {2}\/\/ captured by test\n {2}perf\.budget\('cpu', \{ ios: \{ p50: 1, p95: 2 \} \}\);\n {2}perf\.device\(/);
  assert.ok(r.text.startsWith("perf('other', async () => {});\n\nperf.describe"));
});

test('existing platform-independent budget becomes { ios: new, android: old }, comment after it kept', () => {
  const src = `perf.budget('cpu', { p50: 50, p95: 70 }); // % of one core, keep tight
perf('home', async () => {});
`;
  const r = ok(editContract(ts, src, plan(src, [{ title: 'home', at: "perf('home'", limits: L([38, 44]) }])));
  assert.equal(r.text, `perf.budget('cpu', { ios: { p50: 38, p95: 44 }, android: { p50: 50, p95: 70 } }); // % of one core, keep tight\nperf('home', async () => {});\n`);
});

test('capturing android keeps ios; per-platform budget changes only this platform', () => {
  const src = `perf.budget('cpu', {\n  ios: { p50: 10, p95: 20 },\n  android: { p50: 30, p95: 40 }, // old\n});\nperf('home', async () => {});\n`;
  const r = ok(editContract(ts, src, plan(src, [{ title: 'home', at: "perf('home'", limits: L([33, 44]) }], [], 'android')));
  assert.equal(r.text, `perf.budget('cpu', {\n  ios: { p50: 10, p95: 20 },\n  android: { p50: 33, p95: 44 }, // old\n});\nperf('home', async () => {});\n`);
});

test('keyed budget without this platform: the platform is added, the other untouched', () => {
  const src = `perf.budget('cpu', { android: { p50: 30, p95: 40 } });\nperf('home', async () => {});\n`;
  const r = ok(editContract(ts, src, plan(src, [{ title: 'home', at: "perf('home'", limits: L([1, 2]) }])));
  assert.match(r.text, /perf\.budget\('cpu', \{ ios: \{ p50: 1, p95: 2 \}, android: \{ p50: 30, p95: 40 \} \}\);/);
});

test('plain budget inside perf.platform(this platform) is edited in place; the other platform is not involved', () => {
  const src = `perf.platform('ios', () => {\n  perf.budget('cpu', { p50: 50, p95: 70 }); // ios only\n});\nperf('home', async () => {});\n`;
  const r = ok(editContract(ts, src, plan(src, [{ title: 'home', at: "perf('home'", limits: L([38, 44]) }])));
  assert.match(r.text, /perf\.budget\('cpu', \{ p50: 38, p95: 44 \}\); \/\/ ios only/);
  // capturing android does not touch it: a new android budget is added instead
  const a = ok(editContract(ts, src, plan(src, [{ title: 'home', at: "perf('home'", limits: L([1, 2]) }], [], 'android')));
  assert.match(a.text, /perf\.budget\('cpu', \{ p50: 50, p95: 70 \}\); \/\/ ios only/);
  assert.match(a.text, /perf\.budget\('cpu', \{ android: \{ p50: 1, p95: 2 \} \}\);/);
});

test('an inner describe budget wins over the file budget: it is the one edited', () => {
  const src = `perf.budget('cpu', { p50: 50, p95: 70 });\nperf.describe('posts', () => {\n  perf.budget('cpu', { p95: 80 });\n  perf('list', async () => {});\n});\n`;
  const r = ok(editContract(ts, src, plan(src, [{ title: 'posts › list', at: "perf('list'", limits: L([38, 44]) }])));
  assert.match(r.text, /^perf\.budget\('cpu', \{ p50: 50, p95: 70 \}\);/);
  assert.match(r.text, /perf\.budget\('cpu', \{ ios: \{ p50: 38, p95: 44 \}, android: \{ p95: 80 \} \}\);/);
});

test('existing perf.device: same reference stays; different one is replaced only when the plan says so', () => {
  const src = `perf.device({ ios: { name: 'iPhone 17', kind: 'simulator' }, android: { name: 'Pixel 8', kind: 'device' } });\nperf.budget('cpu', { ios: { p50: 1, p95: 2 } });\nperf('home', async () => {});\n`;
  const same = ok(editContract(ts, src, plan(src, [{ title: 'home', at: "perf('home'", limits: L([3, 4]) }])));
  assert.match(same.text, /perf\.device\(\{ ios: \{ name: 'iPhone 17', kind: 'simulator' \}, android: \{ name: 'Pixel 8', kind: 'device' \} \}\);/);
  assert.match(same.text, /ios: \{ p50: 3, p95: 4 \}/);
  const pro = { name: 'iPhone 17 Pro', kind: 'simulator' as const, os: 'iOS 26.0' };
  const swapped = ok(editContract(ts, src, plan(src, [{ title: 'home', at: "perf('home'", limits: L([3, 4]), reference: pro }])));
  assert.match(swapped.text, /perf\.device\(\{ ios: \{ name: 'iPhone 17 Pro', kind: 'simulator', os: 'iOS 26\.0' \}, android: \{ name: 'Pixel 8', kind: 'device' \} \}\);/);
});

test('shared scope, different numbers: refused, nothing written, both tests named', () => {
  const src = `perf.describe('posts', () => {\n  perf('a', async () => {});\n  perf('b', async () => {});\n});\n`;
  const r = editContract(ts, src, plan(src, [
    { title: 'posts › a', at: "perf('a'", limits: L([10, 20]), reference: IOS },
    { title: 'posts › b', at: "perf('b'", limits: L([30, 40]), reference: IOS },
  ]));
  assert.ok('problems' in r);
  assert.match(r.problems[0], /posts › b/);
  assert.match(r.problems[0], /applies to every test under it/);
});

test('shared scope, equal numbers: one budget for both', () => {
  const src = `perf.describe('posts', () => {\n  perf('a', async () => {});\n  perf('b', async () => {});\n});\n`;
  const r = ok(editContract(ts, src, plan(src, [
    { title: 'posts › a', at: "perf('a'", limits: L([10, 20]), reference: IOS },
    { title: 'posts › b', at: "perf('b'", limits: L([10, 20]), reference: IOS },
  ])));
  assert.equal(r.text.match(/perf\.budget\(/g)!.length, 1);
  assert.equal(r.text.match(/perf\.device\(/g)!.length, 1);
});

test('a scoped budget would also reach a test that was not captured: refused', () => {
  const src = `perf.describe('posts', () => {\n  perf('a', async () => {});\n  perf('b', async () => {});\n});\n`;
  const r = editContract(ts, src, plan(src, [{ title: 'posts › a', at: "perf('a'", limits: L([10, 20]), reference: IOS }], [{ title: 'posts › b', at: "perf('b'" }]));
  assert.ok('problems' in r);
  assert.match(r.problems[0], /'posts › b', which this capture did not measure/);
});

test('one perf() call in a loop that measured different numbers per iteration: refused', () => {
  const src = `for (const n of [1, 2]) {\n  perf(\`list \${n}\`, async () => {});\n}\n`;
  const r = editContract(ts, src, plan(src, [
    { title: 'list 1', at: 'perf(`list', limits: L([10, 20]) },
    { title: 'list 2', at: 'perf(`list', limits: L([30, 40]) },
  ]));
  assert.ok('problems' in r);
});

test('limits that are not an object literal are not guessed at', () => {
  const src = `const LIMITS = { p50: 1, p95: 2 };\nperf.budget('cpu', LIMITS);\nperf('home', async () => {});\n`;
  const r = editContract(ts, src, plan(src, [{ title: 'home', at: "perf('home'", limits: L([3, 4]) }]));
  assert.ok('problems' in r);
  assert.match(r.problems[0], /not an object literal/);
});

test('a budget declared after the test does not apply to it: a new one is added', () => {
  const src = `perf('home', async () => {});\nperf.budget('cpu', { p50: 50, p95: 70 });\nperf('later', async () => {});\n`;
  const r = ok(editContract(ts, src, plan(src, [{ title: 'home', at: "perf('home'", limits: L([3, 4]) }], [{ title: 'later', at: "perf('later'" }])));
  assert.match(r.text, /perf\.budget\('cpu', \{ p50: 50, p95: 70 \}\);/); // untouched
  assert.match(r.text, /^\/\/ captured by test\nperf\.budget\('cpu', \{ ios: \{ p50: 3, p95: 4 \} \}\);/);
});

test('unchanged numbers leave the file byte for byte the same', () => {
  const src = `perf.budget('cpu', { ios: { p50: 3, p95: 4 } });\nperf('home', async () => {});\n`;
  const r = ok(editContract(ts, src, plan(src, [{ title: 'home', at: "perf('home'", limits: L([3, 4]) }])));
  assert.equal(r.text, src);
});

test('a call that cannot be found at the recorded site is reported', () => {
  const src = `perf('home', async () => {});\n`;
  const r = editContract(ts, src, { platform: 'ios', captured: [{ title: 'x', site: { line: 40, col: 1 }, limits: L([1, 2]) }], all: [{ title: 'x', site: { line: 40, col: 1 } }], comment: 'c' });
  assert.ok('problems' in r);
});

test('renderDiff shows changed lines with context', () => {
  const d = renderDiff('a\nb\nc\nd\ne\nf\n', 'a\nb\nX\nd\ne\nf\n', 'f.ts');
  assert.match(d, /- c\n\+ X/);
  assert.ok(!d.includes('  f'));
});
