import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runInstalledApp } from './installed-app.ts';
import { RunChildError } from './run-child.ts';

const CONFIG = `targets: { droid: mobile({ platform: 'android', device: 'my-avd' }) }`;
const phone = { device: { platform: 'android' as const, kind: 'device' as const, id: 'R5C', name: 'Pixel 8' }, value: 'R5C' };

test('a run of an app that is already installed is pointed at the device by its config, never by --device', () => {
  const root = mkdtempSync(join(tmpdir(), 'perfkit-installed-'));
  try {
    const run = runInstalledApp(root, CONFIG, phone);
    assert.equal(run.args[0], '--config');
    assert.equal(run.args.includes('--device'), false); // it looks for this project's own build, which a test package does not have
    assert.match(readFileSync(run.args[1], 'utf8'), /device: 'R5C'/);
    assert.deepEqual(run.env, { PERFKIT_DEVICE_OVERRIDE: 'android:Pixel 8' });
    run.remove();
    assert.deepEqual(readdirSync(root), []);
    assert.throws(() => runInstalledApp(root, `mobile({ platform: 'ios' })`, phone), RunChildError);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
