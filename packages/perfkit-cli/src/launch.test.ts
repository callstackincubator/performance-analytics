import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clearAndLaunchApp, contractApp, launchApp, type LaunchDevice } from './launch.ts';

function fakeDevice() {
  const calls: unknown[][] = [];
  const device: LaunchDevice = {
    openApp: async (...a) => void calls.push(['openApp', ...a]),
    openLink: async (...a) => void calls.push(['openLink', ...a]),
    setPermission: async (...a) => void calls.push(['setPermission', ...a]),
  };
  return { device, calls };
}

test('iOS: relaunch with -PERF_CONTRACT <id>', async () => {
  const { device, calls } = fakeDevice();
  await launchApp(device, { platform: 'ios', appId: 'org.x' }, 'a › b');
  assert.deepEqual(calls, [['openApp', 'org.x', { relaunch: true, launchArguments: ['-PERF_CONTRACT', 'a › b'] }]]);
});

test('Android: force-stop by serial, then open perf://contract/<encoded id> into the app', async () => {
  const { device, calls } = fakeDevice();
  const adb: string[][] = [];
  await launchApp(device, { platform: 'android', appId: 'com.x', serial: 'emulator-5554', adb: (a) => void adb.push(a) }, 'a b');
  assert.deepEqual(adb, [['-s', 'emulator-5554', 'shell', 'am', 'force-stop', 'com.x']]);
  assert.deepEqual(calls, [['openLink', 'perf://contract/a%20b', { app: 'com.x' }]]);
});

test('Android without a serial, or another platform, is an error', async () => {
  const { device } = fakeDevice();
  await assert.rejects(launchApp(device, { platform: 'android', appId: 'com.x' }, 'a'), /no adb serial/);
  await assert.rejects(launchApp(device, { platform: 'web', appId: 'x' }, 'a'), /unsupported platform/);
});

test('clearAndLaunchApp, Android: pm clear by serial, then the contract launch (no launch before the clear)', async () => {
  const { device, calls } = fakeDevice();
  const order: string[] = [];
  await clearAndLaunchApp(
    device,
    { platform: 'android', appId: 'com.x', serial: 'emulator-5554', adb: (a) => void order.push(`adb ${a.slice(2).join(' ')}`) },
    'a b',
    async () => void order.push('e2e clearState'),
  );
  assert.deepEqual(order, ['adb shell pm clear com.x', 'adb shell am force-stop com.x']);
  assert.deepEqual(calls, [['openLink', 'perf://contract/a%20b', { app: 'com.x' }]]);
});

test('clearAndLaunchApp, iOS: e2e clearState first, then relaunch with the launch argument', async () => {
  const { device, calls } = fakeDevice();
  const order: string[] = [];
  await clearAndLaunchApp(device, { platform: 'ios', appId: 'org.x' }, 'id', async () => void order.push('clearState'));
  assert.deepEqual(order, ['clearState']);
  assert.deepEqual(calls, [['openApp', 'org.x', { relaunch: true, launchArguments: ['-PERF_CONTRACT', 'id'] }]]);
});

test('clearAndLaunchApp, Android without a serial is an error before anything is cleared', async () => {
  const { device } = fakeDevice();
  await assert.rejects(clearAndLaunchApp(device, { platform: 'android', appId: 'com.x' }, 'a', async () => {}), /no adb serial/);
});

test('contractApp: open, restart and clearState carry the contract; everything else is the real app', async () => {
  const log: string[] = [];
  const real = {
    baseUrl: 'x',
    open: async () => void log.push('real open'),
    restart: async () => void log.push('real restart'),
    clearState: async () => void log.push('real clearState'),
    back: async function (this: unknown) {
      log.push(`real back ${this === real}`);
    },
  };
  const app = contractApp(real, { launch: async () => void log.push('launch'), clearAndLaunch: async () => void log.push('clear+launch') });
  await app.open();
  await app.restart();
  await app.clearState();
  await app.back();
  assert.equal(app.baseUrl, 'x');
  assert.deepEqual(log, ['launch', 'launch', 'clear+launch', 'real back true']);
});

test('Android: app.permissions are set after force-stop and before the contract launch', async () => {
  const { device, calls } = fakeDevice();
  const order: string[] = [];
  await launchApp(
    { ...device, setPermission: async (n, s) => void order.push(`set ${n} ${s}`), openLink: async () => void order.push('openLink') },
    { platform: 'android', appId: 'com.x', serial: 's', adb: () => void order.push('force-stop'), permissions: { camera: 'grant', notifications: 'deny' } },
    'a',
  );
  assert.deepEqual(order, ['force-stop', 'set camera grant', 'set notifications deny', 'openLink']);
  assert.deepEqual(calls, []);
});

test('Android: a failing permission change fails the launch before the app starts', async () => {
  const { device, calls } = fakeDevice();
  await assert.rejects(
    launchApp({ ...device, setPermission: async () => { throw new Error('bad permission'); } }, { platform: 'android', appId: 'com.x', serial: 's', adb: () => {}, permissions: { camera: 'grant' } }, 'a'),
    /bad permission/,
  );
  assert.deepEqual(calls, []);
});

test('Android: permissions with a device that has no setPermission is an error, not a silent prompt', async () => {
  await assert.rejects(
    launchApp({ openApp: async () => {}, openLink: async () => {} }, { platform: 'android', appId: 'com.x', serial: 's', adb: () => {}, permissions: { camera: 'grant' } }, 'a'),
    /no setPermission/,
  );
});

test('iOS: permissions are left to e2e (openApp presets app.permissions on a relaunch)', async () => {
  const { device, calls } = fakeDevice();
  await launchApp(device, { platform: 'ios', appId: 'org.x', permissions: { camera: 'grant' } }, 'a');
  assert.deepEqual(calls.map((c) => c[0]), ['openApp']);
});

test('iOS lab: the screen-awake switch is passed only when asked, and only with a lab host', async () => {
  const run = async (t: object) => { const { device, calls } = fakeDevice(); await launchApp(device, { platform: 'ios', appId: 'org.x', ...t } as any, 'id'); return (calls[0][2] as { launchArguments: string[] }).launchArguments; };
  assert.deepEqual(await run({ labHost: 'http://1.2.3.4:5' }), ['-PERF_CONTRACT', 'id', '-PERFKIT_LAB_HOST', 'http://1.2.3.4:5']);
  assert.deepEqual(await run({ labHost: 'http://1.2.3.4:5', labScreenAwake: true, labIntervalMs: 250 }), ['-PERF_CONTRACT', 'id', '-PERFKIT_LAB_HOST', 'http://1.2.3.4:5', '-PERFKIT_LAB_INTERVAL_MS', '250', '-PERFKIT_LAB_SCREEN_AWAKE', '1']);
  assert.deepEqual(await run({ labScreenAwake: true }), ['-PERF_CONTRACT', 'id']);
});
