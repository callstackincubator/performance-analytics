import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bundleIdFor, permissionsFor, transitionFor } from './e2e-config.ts';

const config = `export default {
  agents: { default: { model: x } },
  targets: [
    { name: 'ios', engine: mobile({ platform: 'ios', device: 'iPhone 17 Pro' }), app: { bundleId: 'com.example.ios-app' } },
    {
      name: 'android',
      app: { bundleId: "com.example.androidapp" },
      engine: mobile({ platform: 'android', device: 'emulator-5554' }),
    },
    { name: 'web', engine: mobile({ platform: 'android' }) },
  ],
};`;

test('bundleIdFor picks the bundle id of the target whose engine matches the platform', () => {
  assert.equal(bundleIdFor(config, 'ios'), 'com.example.ios-app');
  assert.equal(bundleIdFor(config, 'android'), 'com.example.androidapp');
});

test('bundleIdFor never falls back to another target or the outer config object', () => {
  const onlyIos = `export default { targets: [
    { engine: mobile({ platform: 'android' }) },
    { engine: mobile({ platform: 'ios' }), app: { bundleId: 'com.example.ios' } },
  ] };`;
  assert.equal(bundleIdFor(onlyIos, 'android'), undefined);
});

test('transitionFor reads the literal transition of the matching platform', () => {
  const text = `export default { targets: [
    { engine: mobile({ platform: 'ios', transition: 800 }) },
    { engine: mobile({
      platform: 'android',
      transition: 1200,
    }) },
    { engine: mobile({ platform: 'android', transition: slow }) },
  ] };`;
  assert.equal(transitionFor(text, 'ios'), 800);
  assert.equal(transitionFor(text, 'android'), 1200);
  assert.equal(transitionFor(config, 'android'), undefined);
  assert.equal(transitionFor(`mobile({ platform: 'ios', transition: slow })`, 'ios'), undefined);
});

test('permissionsFor reads the literal app.permissions of the target whose engine matches the platform', () => {
  const text = `export default { targets: [
    { name: 'ios', engine: mobile({ platform: 'ios' }), app: { bundleId: 'a', permissions: { camera: 'grant' } } },
    { name: 'android', app: { bundleId: 'b', permissions: { 'media-library': "deny", location: 'grant', notifications: 'reset', camera: cond } }, engine: mobile({ platform: 'android' }) },
  ] };`;
  assert.deepEqual(permissionsFor(text, 'ios'), { camera: 'grant' });
  assert.deepEqual(permissionsFor(text, 'android'), { 'media-library': 'deny', location: 'grant', notifications: 'reset' });
  assert.deepEqual(permissionsFor(config, 'android'), {});
});

test('deviceEnvVars lists the env vars naming a device, with their values when set', async () => {
  const { deviceEnvVars } = await import('./e2e-config.ts');
  const text = `mobile({ platform: 'ios', device: process.env.PERFKIT_TEST_IOS ?? 'iPhone 17 Pro' }), mobile({ platform: 'android', device: 'Pixel' })`;
  assert.deepEqual(deviceEnvVars(text), []);
  process.env.PERFKIT_TEST_IOS = ' 0000-AAAA ';
  try {
    assert.deepEqual(deviceEnvVars(text), [{ name: 'PERFKIT_TEST_IOS', value: '0000-AAAA' }]);
  } finally {
    delete process.env.PERFKIT_TEST_IOS;
  }
});
