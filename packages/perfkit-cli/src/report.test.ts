import assert from 'node:assert/strict';
import test from 'node:test';
import { fpsCell } from './report.ts';

test('fpsCell names the virtual device kind of the platform', () => {
  assert.equal(fpsCell({ fpsAvailable: false, platform: 'android' }, null), 'n/a (emulator)');
  assert.equal(fpsCell({ fpsAvailable: false, platform: 'ios' }, null), 'n/a (simulator)');
  assert.equal(fpsCell({ fpsAvailable: false }, null), 'n/a (simulator)');
  assert.equal(fpsCell({ fpsAvailable: true, platform: 'android' }, null), 'n/a');
  assert.equal(fpsCell({ fpsAvailable: true, platform: 'android' }, 59), '59');
});
