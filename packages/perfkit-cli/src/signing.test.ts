import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { checkGetTaskAllow, findDeviceApp, hasGetTaskAllow } from './signing.ts';

const dirs: string[] = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'perf-sign-'));
  dirs.push(d);
  return d;
};
const plist = (v: string) => `<?xml version="1.0"?><plist version="1.0"><dict><key>application-identifier</key><string>X.org.app</string><key>get-task-allow</key>\n\t<${v}/></dict></plist>`;

test('hasGetTaskAllow reads the entitlement value', () => {
  assert.equal(hasGetTaskAllow(plist('true')), true);
  assert.equal(hasGetTaskAllow(plist('false')), false);
  assert.equal(hasGetTaskAllow('<dict><key>aps-environment</key><string>production</string></dict>'), false);
  assert.equal(hasGetTaskAllow(''), false);
});

test('checkGetTaskAllow passes a development build', () => {
  assert.equal(checkGetTaskAllow('/a.app', () => ({ status: 0, stdout: plist('true'), stderr: '' })), undefined);
});

test('checkGetTaskAllow explains how to fix a missing entitlement', () => {
  const msg = checkGetTaskAllow('/a.app', () => ({ status: 0, stdout: plist('false'), stderr: '' }));
  assert.match(msg ?? '', /without get-task-allow/);
  assert.match(msg ?? '', /Automatically manage signing/);
  assert.match(msg ?? '', /perfkit-cli build ios --device/);
});

test('checkGetTaskAllow reports an unreadable or unsigned app', () => {
  const msg = checkGetTaskAllow('/a.app', () => ({ status: 1, stdout: '', stderr: '/a.app: code object is not signed at all\n' }));
  assert.match(msg ?? '', /not signed at all/);
  assert.match(msg ?? '', /Signing & Capabilities/);
});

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
