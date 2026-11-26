import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ListedDevice } from './device.ts';
import { findDevice, groupByDevice, overrideDevice, runByDevice, targetsInArgs, targetsOf, withoutConfigAndTarget, type SwitchDeps } from './device-switch.ts';
import { withoutFiles } from './args.ts';

const CONFIG = `import { mobile } from '@e2e-dev/mobile';
export default {
  targets: [
    { name: 'ios', engine: mobile({ platform: 'ios', device: 'iPhone 17 Pro', settle: 150 }), app: { bundleId: 'a' } },
    { name: 'android', engine: mobile({ platform: 'android' }), app: { bundleId: 'a' } },
  ],
};
`;
const dev = (platform: 'ios' | 'android', value: string, extra: Partial<ListedDevice> = {}): ListedDevice => ({ platform, value, label: value, kind: 'simulator', booted: false, ...extra });

test('groupByDevice: config group first, one group per device, files deduplicated', () => {
  const g = groupByDevice([
    { title: 'a', file: 'x.perf.ts', device: 'iPhone SE' },
    { title: 'b', file: 'x.perf.ts', device: ' iphone  se ' },
    { title: 'c', file: 'y.perf.ts' },
    { title: 'd', file: 'z.perf.ts', device: 'Pixel 9' },
    { title: 'e', file: 'w.perf.ts', device: 'iPhone SE' },
  ]);
  assert.deepEqual(g, [
    { device: undefined, files: ['y.perf.ts'] },
    { device: 'iPhone SE', files: ['x.perf.ts', 'w.perf.ts'] },
    { device: 'Pixel 9', files: ['z.perf.ts'] },
  ]);
});

test('groupByDevice: mixed devices in one file throw and name the tests', () => {
  assert.throws(
    () => groupByDevice([{ title: 'small', file: 'x.perf.ts', device: 'iPhone SE' }, { title: 'plain', file: 'x.perf.ts' }]),
    (e: Error) => /x\.perf\.ts/.test(e.message) && /perf\.device\('iPhone SE'\): small/.test(e.message) && /config device: plain/.test(e.message),
  );
});

test('overrideDevice replaces a literal, adds a missing key, and leaves other platforms alone', () => {
  const ios = overrideDevice(CONFIG, 'ios', 'iPhone SE')!;
  assert.match(ios, /mobile\(\{ platform: 'ios', device: 'iPhone SE', settle: 150 \}\)/);
  assert.match(ios, /mobile\(\{ platform: 'android' \}\)/);
  const android = overrideDevice(CONFIG, 'android', "Pixel 9's")!;
  assert.match(android, /mobile\(\{ device: 'Pixel 9\\'s', platform: 'android' \}\)/);
  assert.match(android, /device: 'iPhone 17 Pro'/);
});

test('overrideDevice replaces env-expression, list and shorthand values', () => {
  assert.match(overrideDevice(`mobile({ platform: 'ios', device: process.env.D ?? 'x', settle: 1 })`, 'ios', 'A')!, /device: 'A', settle: 1/);
  assert.match(overrideDevice(`mobile({ platform: 'ios', device: ['a', 'b'] })`, 'ios', 'A')!, /device: 'A' ?\}\)/);
  assert.match(overrideDevice(`mobile({ platform: 'ios', device })`, 'ios', 'A')!, /device: 'A' ?\}\)/);
  assert.equal(overrideDevice(CONFIG, 'ios', 'A')!.includes('iPhone 17 Pro'), false);
});

test('overrideDevice: no mobile() of that platform means undefined', () => {
  assert.equal(overrideDevice(`mobile({ platform: 'ios' })`, 'android', 'A'), undefined);
});

test('targetsOf finds the named targets driving a platform', () => {
  assert.deepEqual(targetsOf(CONFIG, 'ios'), ['ios']);
  assert.deepEqual(targetsOf(CONFIG, 'android'), ['android']);
});

test('findDevice matches name, serial and UDID exactly', () => {
  const list = [dev('ios', 'iPhone 17 Pro', { id: 'AAAA-1' }), dev('ios', 'iPhone 17'), dev('android', 'emulator-5554')];
  assert.equal(findDevice(list, 'iPhone 17')?.value, 'iPhone 17');
  assert.equal(findDevice(list, 'aaaa-1')?.value, 'iPhone 17 Pro');
  assert.equal(findDevice(list, 'emulator-5554')?.platform, 'android');
  assert.equal(findDevice(list, 'iPhone'), undefined);
});

test('findDevice: an AVD name finds the booted emulator listed by its serial', () => {
  const list = [dev('android', 'emulator-5554', { id: 'emulator-5554', name: 'Pixel 10 Pro' }), dev('android', 'R5CT83DJM1Z', { name: 'SM S908E' })];
  assert.equal(findDevice(list, 'Pixel_10_Pro')?.value, 'emulator-5554');
});

test('findDevice: the UDID of a simulator whose name repeats across runtimes resolves (unranked list)', () => {
  const list = [dev('ios', 'iPhone 17 Pro Max', { id: 'CC52-BOOTED' }), dev('ios', 'iPhone 17 Pro Max', { id: '6AE8-OTHER' })];
  assert.equal(findDevice(list, '6ae8-other')?.id, '6AE8-OTHER');
});

test('argument helpers', () => {
  assert.deepEqual(targetsInArgs(['--target', 'a,b', '--target=c', '--grep', 'x']), ['a', 'b', 'c']);
  assert.deepEqual(withoutConfigAndTarget(['--config', 'c.ts', '--grep', 'x', '--target=ios', '--workers', '1']), ['--grep', 'x', '--workers', '1']);
  assert.deepEqual(withoutFiles(['performance/a.perf.ts', '--grep', 'x', '--runs=2', 'b.ts', '--', 'zzz']), ['--grep', 'x', '--runs=2']);
});

function harness(devices: ListedDevice[], status: (argv: string[]) => number = () => 0) {
  const calls = { runs: [] as string[][], writes: {} as Record<string, string>, removed: [] as string[], stops: 0, configAtRun: [] as (string | undefined)[] };
  const deps: SwitchDeps = {
    root: '/p',
    args: ['--grep', 'x'],
    configPath: '/p/e2e.config.ts',
    readConfig: () => CONFIG,
    writeConfig: (p, t) => { calls.writes[p] = t; },
    removeConfig: (p) => { calls.removed.push(p); },
    listDevices: async () => devices,
    runE2e: (argv) => { calls.runs.push(argv); calls.configAtRun.push(calls.writes[argv[argv.indexOf('--config') + 1]]); return status(argv); },
    stop: () => { calls.stops++; },
  };
  return { deps, calls };
}

test('runByDevice: the config group runs on the original config, each device on its own derived config, which is removed', async () => {
  const { deps, calls } = harness([dev('ios', 'iPhone SE'), dev('android', 'Pixel 9', { kind: 'emulator' })]);
  const code = await runByDevice(
    [{ files: ['plain.perf.ts'] }, { device: 'iPhone SE', files: ['small.perf.ts'] }, { device: 'Pixel 9', files: ['droid.perf.ts'] }],
    deps,
  );
  assert.equal(code, 0);
  assert.deepEqual(calls.runs, [
    ['performance/plain.perf.ts', '--grep', 'x', '--config', '/p/e2e.config.ts'],
    ['performance/small.perf.ts', '--grep', 'x', '--config', '/p/e2e.perf-device-0.config.ts', '--target', 'ios'],
    ['performance/droid.perf.ts', '--grep', 'x', '--config', '/p/e2e.perf-device-1.config.ts', '--target', 'android'],
  ]);
  assert.match(calls.configAtRun[1]!, /platform: 'ios', device: 'iPhone SE'/); // the override is what e2e reads
  assert.match(calls.configAtRun[2]!, /device: 'Pixel 9', platform: 'android'/);
  assert.deepEqual(calls.removed, ['/p/e2e.perf-device-0.config.ts', '/p/e2e.perf-device-1.config.ts']);
  assert.equal(calls.stops, 3);
});

test('runByDevice: an unavailable device fails before any run starts', async () => {
  const { deps, calls } = harness([dev('ios', 'iPhone 17 Pro')]);
  await assert.rejects(runByDevice([{ files: ['a.perf.ts'] }, { device: 'iPhone 99', files: ['b.perf.ts'] }], deps), /perf\.device\('iPhone 99'\): no such device.*Available: iPhone 17 Pro/);
  assert.equal(calls.runs.length, 0);
  assert.deepEqual(calls.writes, {});
});

test('runByDevice: worst status wins, a failing group does not stop the others, configs are still removed', async () => {
  const { deps, calls } = harness([dev('ios', 'iPhone SE')], (argv) => (argv[0].includes('plain') ? 1 : 0));
  assert.equal(await runByDevice([{ files: ['plain.perf.ts'] }, { device: 'iPhone SE', files: ['small.perf.ts'] }], deps), 1);
  assert.equal(calls.runs.length, 2);
  assert.equal(calls.removed.length, 1);
});

test('runByDevice: --target narrows the device group to the user targets of that platform', async () => {
  const { deps, calls } = harness([dev('ios', 'iPhone SE')]);
  deps.args = ['--target', 'ios,android'];
  await runByDevice([{ device: 'iPhone SE', files: ['s.perf.ts'] }], deps);
  assert.deepEqual(calls.runs[0].slice(-2), ['--target', 'ios']);
  deps.args = ['--target', 'android'];
  await assert.rejects(runByDevice([{ device: 'iPhone SE', files: ['s.perf.ts'] }], deps), /none of --target android drives ios/);
});

test('runByDevice: a device whose platform the config has no target for is an error', async () => {
  const { deps } = harness([dev('android', 'Pixel 9')]);
  deps.readConfig = () => `mobile({ platform: 'ios' })`;
  await assert.rejects(runByDevice([{ device: 'Pixel 9', files: ['a.perf.ts'] }], deps), /no mobile\(\{ platform: 'android' \}\) target/);
});

test('resolveGroupDevice: an emulator serial that is not running says to use the AVD name', async () => {
  const { resolveGroupDevice } = await import('./device-switch.ts');
  assert.throws(() => resolveGroupDevice([dev('android', 'Pixel_10_Pro')], 'emulator-5554'), /only while it runs.*AVD name/);
});

test('runByDevice removes derived configs a killed run left behind, and stops at a cancel', async () => {
  const removed: string[] = [];
  const ran: string[][] = [];
  let cancel = false;
  const deps: SwitchDeps = {
    root: '/p', args: [], configPath: '/p/e2e.config.ts',
    readConfig: () => "export default { targets: [{ name: 'ios', engine: mobile({ platform: 'ios', device: 'iPhone 17 Pro' }) }] };",
    writeConfig: () => {}, removeConfig: (p) => removed.push(p), stop: () => {},
    listDevices: async () => [dev('ios', 'iPhone 17'), dev('ios', 'iPhone 16')],
    listDir: () => ['e2e.config.ts', 'e2e.perf-device-0.config.ts', 'e2e.perf-device-12.config.ts', 'e2e.perf-device-x.config.ts'],
    runE2e: async (argv) => { ran.push(argv); cancel = true; return 130; },
    cancelled: () => cancel,
  };
  const status = await runByDevice([{ device: 'iPhone 17', files: ['a.perf.ts'] }, { device: 'iPhone 16', files: ['b.perf.ts'] }], deps);
  assert.deepEqual(removed.slice(0, 2), ['/p/e2e.perf-device-0.config.ts', '/p/e2e.perf-device-12.config.ts']); // stale ones; not the unrelated name
  assert.equal(removed[2], '/p/e2e.perf-device-0.config.ts'); // this run's own, after its e2e run
  assert.equal(ran.length, 1); // cancelled: iPhone 16 never runs
  assert.equal(status, 130);
});

test('runByDevice: perf.device given a phone UDID writes the phone name (e2e finds a phone by name only); a simulator UDID stays', async () => {
  const phone = dev('ios', "Hur's iPhone", { kind: 'device', id: '00008150-0012' });
  const sim = dev('ios', 'iPhone 17 Pro Max', { id: '6AE8-OTHER' });
  const { deps, calls } = harness([phone, sim]);
  await runByDevice([{ device: '00008150-0012', files: ['a.perf.ts'] }], deps);
  assert.match(calls.configAtRun[0]!, /platform: 'ios', device: "Hur's iPhone"|device: ["']Hur(\\'|')s iPhone["']/);
  const h2 = harness([phone, sim]);
  await runByDevice([{ device: '6AE8-OTHER', files: ['a.perf.ts'] }], h2.deps);
  assert.match(h2.calls.configAtRun[0]!, /device: '6AE8-OTHER'/);
});
