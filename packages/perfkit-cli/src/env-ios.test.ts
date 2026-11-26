import assert from 'node:assert/strict';
import { test } from 'node:test';
import { owningAppDir, parseInstalledApps, parseRunningProcesses, planIosInstall, processesToClose } from './env-ios.ts';
import { applyIosEnvironment, resolveIosApp } from './env-ios-run.ts';
import type { Runner } from './doctor-probe.ts';

const B = 'file:///private/var/containers/Bundle/Application';
const apps = (list: [string, string][]) => JSON.stringify({ result: { apps: list.map(([bundleIdentifier, url]) => ({ bundleIdentifier, url })) } });
const procs = (list: [number, string][]) => JSON.stringify({ result: { runningProcesses: list.map(([processIdentifier, executable]) => ({ processIdentifier, executable })) } });

const APPS = apps([
  ['com.apple.mobilenotes', `${B}/AAAA/MobileNotes.app/`],
  ['com.apple.mobilesafari', `${B}/BBBB/MobileSafari.app/`],
  ['org.example.BareRN', `${B}/CCCC/BareRN.app/`],
  ['com.hurali.agentdevice.runner.uitests.xctrunner', `${B}/DDDD/AgentDeviceRunnerUITests-Runner.app/`],
  ['com.apple.Preferences', 'file:///Applications/Preferences.app/'],
  ['com.apple.springboard', 'file:///System/Library/CoreServices/SpringBoard.app/'],
]);
const PROCS = procs([
  [1, 'file:///sbin/launchd'],
  [407, `${B}/AAAA/MobileNotes.app/PlugIns/com.apple.mobilenotes.WidgetExtension.appex/com.apple.mobilenotes.WidgetExtension`],
  [500, `${B}/AAAA/MobileNotes.app/MobileNotes`],
  [510, `${B}/BBBB/MobileSafari.app/MobileSafari`],
  [520, `${B}/CCCC/BareRN.app/BareRN`],
  [521, `${B}/CCCC/BareRN.app/PlugIns/Widget.appex/Widget`],
  [530, `${B}/DDDD/AgentDeviceRunnerUITests-Runner.app/AgentDeviceRunnerUITests-Runner`],
  [600, 'file:///Applications/Preferences.app/Preferences'],
  [601, 'file:///System/Library/CoreServices/SpringBoard.app/SpringBoard'],
  [602, 'file:///private/preboot/Cryptexes/App/usr/libexec/SafariBookmarksSyncAgent'],
  [603, `${B}/ZZZZ/Unlisted.app/Unlisted`], // not in the apps list: left alone
]);

test('parse: apps keep the .app dir, processes drop bad pids', () => {
  assert.deepEqual(parseInstalledApps(APPS)[0], { bundleId: 'com.apple.mobilenotes', dir: '/private/var/containers/Bundle/Application/AAAA/MobileNotes.app' });
  assert.deepEqual(parseRunningProcesses(procs([[0, 'file:///a'], [5, 'file:///b']])), [{ pid: 5, executable: '/b' }]);
  assert.deepEqual(parseInstalledApps('{}'), []);
});

test('owningAppDir: main executable and appex both map to their .app', () => {
  assert.equal(owningAppDir('/x/Foo.app/Foo'), '/x/Foo.app');
  assert.equal(owningAppDir('/x/Foo.app/PlugIns/W.appex/W'), '/x/Foo.app');
  assert.equal(owningAppDir('/sbin/launchd'), undefined);
});

test('processesToClose: user apps and their appex, never system, the app under test or test tooling', () => {
  const t = processesToClose(parseInstalledApps(APPS), parseRunningProcesses(PROCS), 'org.example.BareRN');
  assert.deepEqual(t, [{ pid: 407, bundleId: 'com.apple.mobilenotes' }, { pid: 500, bundleId: 'com.apple.mobilenotes' }, { pid: 510, bundleId: 'com.apple.mobilesafari' }]);
});

test('processesToClose: the app under test keeps its appex too; without appId it is closed', () => {
  const all = processesToClose(parseInstalledApps(APPS), parseRunningProcesses(PROCS)).map((x) => x.pid);
  assert.deepEqual(all, [407, 500, 510, 520, 521]);
});

test('processesToClose: an app outside the user root is never matched, even if listed', () => {
  const sys = apps([['com.apple.Preferences', 'file:///Applications/Preferences.app/']]);
  assert.deepEqual(processesToClose(parseInstalledApps(sys), parseRunningProcesses(procs([[9, 'file:///Applications/Preferences.app/Preferences']]))), []);
});

test('planIosInstall: keep / missing inputs / missing file / absent app', () => {
  assert.equal(planIosInstall({ install: 'keep' }, true, true).kind, 'already-set');
  assert.match((planIosInstall({ install: 'clear-data', app: '/x.app' }, true, true) as any).reason, /needs appId/);
  assert.match((planIosInstall({ install: 'clear-data', appId: 'a.b' }, true, true) as any).reason, /needs the built \.app/);
  const missing = planIosInstall({ install: 'fresh', appId: 'a.b', app: '/x.app' }, true, false) as any;
  assert.equal(missing.kind, 'skip');
  assert.match(missing.reason, /nothing uninstalled/);
  const args = (p: any) => p.steps.map((s: any) => s.args.join(' '));
  assert.deepEqual(args(planIosInstall({ install: 'clear-data', appId: 'a.b', app: '/x.app' }, true, true)), ['uninstall app a.b', 'install app /x.app']);
  assert.deepEqual(args(planIosInstall({ install: 'fresh', appId: 'a.b', app: '/x.app' }, undefined, true)), ['uninstall app a.b', 'install app /x.app']); // unknown: still uninstall
  assert.deepEqual(args(planIosInstall({ install: 'fresh', appId: 'a.b', app: '/x.app' }, false, true)), ['install app /x.app']); // known absent: skip uninstall
});

/** A fake devicectl: serves the two JSON reads, records every other call, and forgets terminated pids. */
function fake(o: { dead?: number[]; failTerminate?: number[]; installed?: boolean } = {}) {
  const calls: string[] = [];
  let live = parseRunningProcesses(PROCS).filter((p) => !o.dead?.includes(p.pid));
  let installed = o.installed ?? true;
  const run: Runner = async (_c, a) => {
    const line = a.join(' ');
    if (line.includes('info apps')) return installed ? APPS : apps([]);
    if (line.includes('info processes')) return procs(live.map((p) => [p.pid, `file://${p.executable}`]));
    calls.push(a.slice(2, 5).join(' ') + (a.includes('--pid') ? ` ${a[a.indexOf('--pid') + 1]}` : ''));
    if (a.includes('--pid')) {
      const pid = Number(a[a.indexOf('--pid') + 1]);
      if (o.failTerminate?.includes(pid)) throw Object.assign(new Error('x'), { stderr: 'No such process' });
      live = live.filter((p) => p.pid !== pid);
    }
    if (a[2] === 'uninstall') installed = false;
    if (a[2] === 'install') installed = true;
    return '';
  };
  return { run, calls };
}

test('apply otherApps: terminates exactly the planned pids and reports applied', async () => {
  const f = fake();
  const [r] = await applyIosEnvironment({ udid: 'U', wanted: { otherApps: 'closed', appId: 'org.example.BareRN' }, run: f.run });
  assert.deepEqual(f.calls.sort(), ['process terminate --pid 407', 'process terminate --pid 500', 'process terminate --pid 510']);
  assert.equal(r.status, 'applied');
  assert.match(r.before, /2 user apps running \(3 processes\)/);
  assert.match(r.note!, /not restarted/);
});

test('apply otherApps: a pid that survives is failed; nothing to close is already-set', async () => {
  const f = fake({ failTerminate: [510] });
  const [r] = await applyIosEnvironment({ udid: 'U', wanted: { otherApps: 'closed', appId: 'org.example.BareRN' }, run: f.run });
  assert.equal(r.status, 'failed');
  assert.match(r.error!, /1 process\(es\) still running.*MobileSafari|1 process\(es\) still running.*com\.apple\.mobilesafari/);
  const g = fake({ dead: [407, 500, 510] });
  assert.equal((await applyIosEnvironment({ udid: 'U', wanted: { otherApps: 'closed', appId: 'org.example.BareRN' }, run: g.run }))[0].status, 'already-set');
});

test('apply otherApps: an unreadable device is skipped, never guessed', async () => {
  const run: Runner = async () => { throw new Error('locked'); };
  const [r] = await applyIosEnvironment({ udid: 'U', wanted: { otherApps: 'closed' }, run });
  assert.equal(r.status, 'skipped');
  assert.match(r.error!, /locked/);
});

test('apply install: uninstall then install, verified by a fresh read', async () => {
  const f = fake();
  const [r] = await applyIosEnvironment({ udid: 'U', wanted: { install: 'clear-data', appId: 'org.example.BareRN', app: import.meta.filename }, run: f.run });
  assert.deepEqual(f.calls, ['uninstall app org.example.BareRN', `install app ${import.meta.filename}`]);
  assert.equal(r.status, 'applied');
  assert.equal(r.before, 'installed');
});

test('apply install: a missing .app is skipped and nothing is uninstalled', async () => {
  const f = fake();
  const [r] = await applyIosEnvironment({ udid: 'U', wanted: { install: 'fresh', appId: 'org.example.BareRN', app: '/nope/BareRN.app' }, run: f.run });
  assert.equal(r.status, 'skipped');
  assert.match(r.error!, /nothing uninstalled/);
  assert.deepEqual(f.calls, []);
});

test('apply install: absent app skips the uninstall; a failing install is failed', async () => {
  const f = fake({ installed: false });
  const [r] = await applyIosEnvironment({ udid: 'U', wanted: { install: 'fresh', appId: 'org.example.BareRN', app: import.meta.filename }, run: f.run });
  assert.deepEqual(f.calls, [`install app ${import.meta.filename}`]);
  assert.equal(r.before, 'not installed');
  const bad: Runner = async (_c, a) => { if (a[2] === 'install') throw Object.assign(new Error('x'), { stderr: 'profile not trusted' }); return a.join(' ').includes('info apps') ? APPS : ''; };
  const [b] = await applyIosEnvironment({ udid: 'U', wanted: { install: 'fresh', appId: 'org.example.BareRN', app: import.meta.filename }, run: bad });
  assert.equal(b.status, 'failed');
  assert.match(b.error!, /install: profile not trusted/);
});

test('apply: install keep and no otherApps -> no results', async () => {
  assert.deepEqual(await applyIosEnvironment({ udid: 'U', wanted: { install: 'keep' }, run: fake().run }), []);
});

test('resolveIosApp: declared or found .app only when its bundle id is the app under test', async () => {
  const d = { exists: () => true, find: () => '/b/BareRN.app', bundleIdOf: async () => 'org.example.BareRN' };
  assert.equal(await resolveIosApp({ root: '/r', appId: 'org.example.BareRN' }, d), '/b/BareRN.app');
  assert.equal(await resolveIosApp({ app: '/mine.app', root: '/r', appId: 'org.example.BareRN' }, d), '/mine.app');
  assert.equal(await resolveIosApp({ root: '/r', appId: 'other.app' }, d), undefined); // stale/unrelated build
  assert.equal(await resolveIosApp({ root: '/r', appId: 'org.example.BareRN' }, { ...d, find: () => undefined }), undefined);
  assert.equal(await resolveIosApp({ app: '/gone.app', root: '/r', appId: 'x' }, { ...d, exists: () => false }), '/gone.app'); // plan reports the missing file
});
