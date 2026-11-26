import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { findDeviceApp } from './signing.ts';

const dirs: string[] = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'perf-sign-'));
  dirs.push(d);
  return d;
};
test('findDeviceApp picks the newest app from the build folder and ignores stale ones', () => {
  const root = tmp();
  const dir = join(root, 'ios/build/Build/Products/Release-iphoneos');
  mkdirSync(join(dir, 'Old.app'), { recursive: true });
  mkdirSync(join(dir, 'New.app'), { recursive: true });
  utimesSync(join(dir, 'Old.app'), new Date(1000), new Date(1000));
  const none = tmp();
  assert.equal(findDeviceApp(root, 0, none), join(dir, 'New.app'));
  assert.equal(findDeviceApp(root, Date.now() + 60_000, none), undefined);
  assert.equal(findDeviceApp(tmp(), 0, none), undefined);
});

test('findDeviceApp falls back to DerivedData', () => {
  const dd = tmp();
  const app = join(dd, 'BareRN-abc/Build/Products/Release-iphoneos/BareRN.app');
  mkdirSync(app, { recursive: true });
  assert.equal(findDeviceApp(tmp(), 0, dd), app);
});

test('findDeviceApp: `accept` skips other projects\' newer apps in DerivedData', () => {
  const dd = tmp();
  const mine = join(dd, 'BareRN-abc/Build/Products/Release-iphoneos/BareRN.app');
  const other = join(dd, 'PerfkitExpo-xyz/Build/Products/Release-iphoneos/PerfkitExpo.app');
  mkdirSync(mine, { recursive: true });
  mkdirSync(other, { recursive: true });
  utimesSync(mine, new Date(1000), new Date(1000)); // the other project's build is newer
  assert.equal(findDeviceApp(tmp(), 0, dd), other);
  assert.equal(findDeviceApp(tmp(), 0, dd, (a) => a.endsWith('BareRN.app')), mine);
  assert.equal(findDeviceApp(tmp(), 0, dd, () => false), undefined);
});
