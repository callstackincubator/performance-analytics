import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePhysicalApps, parsePidof, parseRunningApps, resolvePid } from './process.ts';

test('pidof output: first pid, ignoring junk', () => {
  assert.equal(parsePidof('123 456\n'), 123);
  assert.equal(parsePidof(''), undefined);
  assert.equal(parsePidof('0'), undefined);
});

test('simulator launchctl rows select the app by bundle id, skipping Apple apps', () => {
  const out = '123\t0\tUIKitApplication:com.example.app[abcd][rb-legacy]\n-\t0\tUIKitApplication:com.example.idle[1]\n9\t0\tUIKitApplication:com.apple.Preferences[2]\n';
  assert.deepEqual(parseRunningApps(out), [{ bundleId: 'com.example.app', pid: 123 }]);
});

test('physical iOS apps map running executables to developer-installed bundles', () => {
  const apps = JSON.stringify({ result: { apps: [
    { bundleIdentifier: 'com.example.app', url: 'file:///private/var/containers/Bundle/Application/X/App.app/', builtByDeveloper: true },
    { bundleIdentifier: 'com.store.app', url: 'file:///private/var/containers/Bundle/Application/Y/Store.app/', builtByDeveloper: false },
  ] } });
  const procs = JSON.stringify({ result: { runningProcesses: [
    { executable: 'file:///private/var/containers/Bundle/Application/X/App.app/App', processIdentifier: 77 },
    { executable: 'file:///private/var/containers/Bundle/Application/Y/Store.app/Store', processIdentifier: 78 },
  ] } });
  assert.deepEqual(parsePhysicalApps(apps, procs), [{ bundleId: 'com.example.app', pid: 77 }]);
});

test('resolvePid asks the right tool per platform', async () => {
  const calls: string[][] = [];
  const run = async (file: string, args: string[]) => { calls.push([file, ...args]); return { stdout: file === 'adb' ? '4242\n' : '55\t0\tUIKitApplication:a.b[1]\n' }; };
  assert.equal(await resolvePid({ platform: 'android', kind: 'emulator', id: 'emulator-5554' }, 'a.b', undefined, run), 4242);
  assert.deepEqual(calls[0], ['adb', '-s', 'emulator-5554', 'shell', 'pidof', 'a.b']);
  assert.equal(await resolvePid({ platform: 'ios', kind: 'simulator', id: 'UDID' }, 'a.b', undefined, run), 55);
  assert.deepEqual(calls[1].slice(0, 5), ['xcrun', 'simctl', 'spawn', 'UDID', 'launchctl']);
  const failing = async () => { throw new Error('exit 1'); };
  assert.equal(await resolvePid({ platform: 'android', kind: 'device', id: 's' }, 'a.b', undefined, failing), undefined);
});
