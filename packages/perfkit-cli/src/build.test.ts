import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { parseBuildArgs, type BuildArgs } from './args.ts';
import { BUILD_ENV, androidTargetProblem, contractEnv, expoAndroidGradle, gradleInitArgs, perfInitScript, isExpoProject, loadPerfConfig, renderBuild, resolveBuild, validatePerfConfig } from './build.ts';

const dirs: string[] = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
function project(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'perf-build-'));
  dirs.push(root);
  for (const [f, c] of Object.entries(files)) {
    mkdirSync(join(root, f, '..'), { recursive: true });
    writeFileSync(join(root, f), c);
  }
  return root;
}
const EXPO = JSON.stringify({ dependencies: { expo: '57.0.0' } });
const BARE = JSON.stringify({ dependencies: { 'react-native': '0.80.0' } });
const base = { PATH: '/bin', KEEP: 'me' };

test('env contract names', () => {
  assert.deepEqual(BUILD_ENV, { mocking: 'PERF_MOCKING' });
  assert.deepEqual(contractEnv(), { PERF_MOCKING: '1' });
});

test('Expo default keeps the expo run command and EXPO_PUBLIC env', () => {
  const root = project({ 'package.json': EXPO });
  assert.equal(isExpoProject(root), true);
  const ios = resolveBuild({ platform: 'ios', root, baseEnv: base });
  assert.equal(ios.source, 'expo-default');
  assert.deepEqual(ios.argv, ['npx', 'expo', 'run:ios', '--configuration', 'Release']);
  assert.equal(ios.shell, undefined);
  assert.equal(ios.env.PERF_MOCKING, '1');
  assert.equal(ios.env.KEEP, 'me');
  assert.equal(ios.cwd, root);
  const dev = resolveBuild({ platform: 'ios', root, target: { platform: 'ios', kind: 'device', id: '00008150-000A', name: 'My iPhone' }, extra: ['--no-bundler'], baseEnv: base });
  assert.deepEqual(dev.argv, ['npx', 'expo', 'run:ios', '--configuration', 'Release', '--device', '00008150-000A', '--no-bundler']);
  // Expo Android goes through Gradle: the device is ANDROID_SERIAL
  const droidOn = resolveBuild({ platform: 'android', root, target: { platform: 'android', kind: 'emulator', id: 'emulator-5554', name: 'Pixel 10 Pro' }, baseEnv: base });
  assert.equal(droidOn.env.ANDROID_SERIAL, 'emulator-5554');
  assert.ok(!droidOn.argv.includes('emulator-5554'));
  const droid = resolveBuild({ platform: 'android', root, baseEnv: base });
  assert.equal(droid.source, 'expo-default');
  assert.deepEqual(droid.argv, ['./gradlew', 'installRelease', '--init-script', perfInitScript()]);
  assert.equal(droid.cwd, join(root, 'android'));
  assert.equal(droid.gradleInstall, true);
});

test('a project with neither expo nor react-native fails with a config example', () => {
  const root = project({ 'package.json': JSON.stringify({ dependencies: {} }) });
  assert.equal(isExpoProject(root), false);
  assert.throws(() => resolveBuild({ platform: 'ios', root }), (e: Error) => /neither expo nor react-native/.test(e.message) && /perf\.config\.ts/.test(e.message) && /PERF_MOCKING/.test(e.message) && /react-native run-ios/.test(e.message));
  // a config with only android still fails for ios
  assert.throws(() => resolveBuild({ platform: 'ios', root, config: { build: { android: 'x' } } }), /neither expo nor react-native/);
});

test('string command runs through the shell, extra args are quoted', () => {
  const root = project({ 'package.json': BARE });
  const r = resolveBuild({ platform: 'ios', root, config: { build: { ios: 'make ios' } }, extra: ['--flag', 'a b'], baseEnv: base });
  assert.equal(r.source, 'config');
  assert.equal(r.shell, "make ios --flag 'a b'");
  assert.equal(r.display, "make ios --flag 'a b'");
  assert.equal(r.env.PERF_MOCKING, '1');
});

test('argv command is spawned directly; cwd and env resolve, contract wins', () => {
  const root = project({ 'package.json': BARE });
  const r = resolveBuild({
    platform: 'android',
    root,
    config: { build: { cwd: 'shared', env: { A: 'top', PERF_MOCKING: '0' }, android: { command: ['./gradlew', 'assembleRelease'], cwd: 'android', env: { A: 'entry', B: 'b' } } } },
    extra: ['--info'],
    baseEnv: base,
  });
  assert.deepEqual(r.argv, ['./gradlew', 'assembleRelease', '--info']);
  assert.equal(r.shell, undefined);
  assert.equal(r.cwd, resolve(root, 'android'));
  assert.equal(r.env.A, 'entry');
  assert.equal(r.env.B, 'b');
  assert.equal(r.env.PERF_MOCKING, '1');
  // top-level cwd applies when the entry has none; absolute cwd is kept
  assert.equal(resolveBuild({ platform: 'ios', root, config: { build: { cwd: 'shared', ios: ['x'] } } }).cwd, resolve(root, 'shared'));
  assert.equal(resolveBuild({ platform: 'ios', root, config: { build: { ios: { command: 'x', cwd: '/abs' } } } }).cwd, '/abs');
});

test('a configured command overrides the Expo default', () => {
  const root = project({ 'package.json': EXPO });
  const r = resolveBuild({ platform: 'ios', root, config: { build: { ios: 'eas build --local' } }, baseEnv: base });
  assert.equal(r.source, 'config');
  assert.equal(r.shell, 'eas build --local');
  assert.equal(r.env.PERF_MOCKING, '1');
});

test('config validation', () => {
  assert.deepEqual(validatePerfConfig({}), {});
  assert.throws(() => validatePerfConfig({ buid: {} }), /unknown key "buid"/);
  assert.throws(() => validatePerfConfig({ build: { ios: 5 } }), /build\.ios must be/);
  assert.throws(() => validatePerfConfig({ build: { ios: [] } }), /build\.ios must be/);
  assert.throws(() => validatePerfConfig({ build: { ios: { cmd: 'x' } } }), /unknown key "build\.ios\.cmd"/);
  assert.throws(() => validatePerfConfig({ build: { ios: { command: 'x', env: { A: 1 } } } }), /env must be/);
  assert.throws(() => validatePerfConfig({ build: { windows: 'x' } }), /unknown key "build\.windows"/);
});

test('loadPerfConfig imports perf.config.ts, or returns undefined', async () => {
  assert.equal(await loadPerfConfig(project({ 'package.json': BARE })), undefined);
  const root = project({ 'perf.config.ts': `export default { build: { ios: ['echo', 'hi'] } };\n` });
  assert.deepEqual(await loadPerfConfig(root), { build: { ios: ['echo', 'hi'] } });
  const bad = project({ 'perf.config.ts': `export default { build: { ios: 3 } };\n` });
  await assert.rejects(loadPerfConfig(bad), /perf\.config\.ts: build\.ios must be/);
});

test('parseBuildArgs: --dry-run and --device <device> are consumed, the rest passes through', () => {
  assert.deepEqual(parseBuildArgs(['--dry-run', '--device', "Hur's iPhone", '--foo', '--', 'bar']), { device: "Hur's iPhone", dryRun: true, filters: [], rest: ['--foo', 'bar'] });
  assert.deepEqual(parseBuildArgs(['--device=emulator-5554']), { device: 'emulator-5554', dryRun: false, filters: [], rest: [] });
  assert.deepEqual(parseBuildArgs([]), { dryRun: false, filters: [], rest: [] });
  assert.match(parseBuildArgs(['--device']) as string, /--device needs the device/); // the old bare flag
  assert.match(parseBuildArgs(['--device', '--dry-run']) as string, /--device needs the device/);
});

test('renderBuild prints cwd, command and env', () => {
  const root = project({ 'package.json': BARE });
  const r = resolveBuild({ platform: 'ios', root, config: { build: { ios: 'make ios', env: { FOO: 'bar' } } }, baseEnv: base });
  const out = renderBuild(r, 'ios');
  assert.match(out, /perfkit-cli build ios \(perf\.config\)/);
  assert.match(out, /command: make ios/);
  assert.match(out, /FOO=bar/);
  assert.match(out, /PERF_MOCKING=1/);
  assert.doesNotMatch(out, /KEEP=me/);
});

test('CLI --dry-run prints the command and env, runs nothing; a project with neither expo nor react-native and no config exits 2', () => {
  const cli = fileURLToPath(new URL('./cli.ts', import.meta.url));
  const root = project({ 'e2e.config.ts': 'export default {}', 'package.json': BARE, 'perf.config.ts': `export default { build: { ios: { command: ['sh', '-c', 'touch ran'], env: { X: '1' } } } };\n` });
  const run = (cwd: string, args: string[]) => spawnSync(process.execPath, [cli, 'build', ...args], { cwd, encoding: 'utf8', env: process.env });
  const dry = run(root, ['ios', '--dry-run', '--extra']);
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /command: sh -c 'touch ran' --extra/);
  assert.match(dry.stdout, /X=1/);
  assert.match(dry.stdout, /PERF_MOCKING=1/);
  assert.match(dry.stdout, /dry run: nothing executed/);
  assert.throws(() => readOrThrow(join(root, 'ran')));
  const bare = project({ 'e2e.config.ts': 'export default {}', 'package.json': JSON.stringify({ dependencies: {} }) });
  const fail = run(bare, ['android', '--dry-run']);
  assert.equal(fail.status, 2);
  assert.match(fail.stderr, /neither expo nor react-native/);
});

import { readFileSync } from 'node:fs';
const readOrThrow = (f: string) => readFileSync(f);

// ---- no build type, no device in perf.config.ts ----

test('config: the device and a build type are gone; the error says where they went', () => {
  assert.throws(() => validatePerfConfig({ device: 'iPhone 17 Pro' }), /"device" moved.*e2e\.config\.ts.*always Release/);
  assert.throws(() => validatePerfConfig({ ios: { device: 'x' } }), /"ios" moved/);
  assert.throws(() => validatePerfConfig({ devices: {} }), /unknown key "devices"/);
  assert.deepEqual(validatePerfConfig({ build: { ios: 'x' } }), { build: { ios: 'x' } });
  assert.deepEqual(validatePerfConfig({ startup: { full: 'home.lcp' } }), { startup: { full: 'home.lcp' } });
  assert.throws(() => validatePerfConfig({ startup: { lcp: 'x' } }), /unknown key "startup\.lcp"/);
  assert.throws(() => validatePerfConfig({ startup: { full: ' ' } }), /startup\.full must be the name/);
  assert.throws(() => validatePerfConfig({ startup: 'home.lcp' }), /startup must be an object/);
});

test('bare React Native default: react-native run-<platform> in Release, config overrides it', () => {
  const root = project({ 'package.json': BARE });
  const ios = resolveBuild({ platform: 'ios', root, baseEnv: base });
  assert.equal(ios.source, 'react-native-default');
  assert.deepEqual(ios.argv, ['npx', 'react-native', 'run-ios', '--mode', 'Release', '--no-packager']);
  assert.deepEqual(resolveBuild({ platform: 'android', root, baseEnv: base }).argv, ['npx', 'react-native', 'run-android', '--mode', 'release', '--no-packager', '--extra-params', `--init-script ${perfInitScript()}`]);
  assert.deepEqual(resolveBuild({ platform: 'ios', root, target: { platform: 'ios', kind: 'simulator', id: 'AAAA-1', name: 'iPhone 17' }, baseEnv: base }).argv, ['npx', 'react-native', 'run-ios', '--mode', 'Release', '--no-packager', '--udid', 'AAAA-1']);
  assert.match(renderBuild(ios, 'ios'), /react-native default/);
  assert.equal(resolveBuild({ platform: 'ios', root, config: { build: { ios: 'make ios' } }, baseEnv: base }).source, 'config');
  // Expo wins when both are present (an Expo app also depends on react-native)
  const both = project({ 'package.json': JSON.stringify({ dependencies: { expo: '57.0.0', 'react-native': '0.86.0' } }) });
  assert.equal(resolveBuild({ platform: 'ios', root: both, baseEnv: base }).source, 'expo-default');
});

test('bare RN android: --device becomes run-android --device <serial> (it launches there only) and ANDROID_SERIAL', () => {
  const root = project({ 'package.json': BARE });
  const target = { platform: 'android' as const, kind: 'device' as const, id: 'R5CT83DJM1Z', name: 'SM S908E' };
  const r = resolveBuild({ platform: 'android', root, target, baseEnv: base });
  assert.deepEqual(r.argv.slice(0, 8), ['npx', 'react-native', 'run-android', '--mode', 'release', '--no-packager', '--device', 'R5CT83DJM1Z']);
  assert.equal(r.env.ANDROID_SERIAL, 'R5CT83DJM1Z');
  assert.ok(!resolveBuild({ platform: 'android', root, baseEnv: base }).argv.includes('--device')); // no device: as before
  // a custom command is not rewritten; Android still gets ANDROID_SERIAL
  const custom = resolveBuild({ platform: 'android', root, target, config: { build: { android: 'make' } }, baseEnv: base });
  assert.equal(custom.display, 'make');
  assert.equal(custom.env.ANDROID_SERIAL, 'R5CT83DJM1Z');
});

test('bare RN android build passes the perf Gradle init script; ios, Expo and custom commands do not', () => {
  const script = perfInitScript();
  assert.match(script, /packages[\\/]perfkit-cli[\\/]android[\\/]perf\.init\.gradle$/);
  assert.ok(existsSync(script));
  assert.deepEqual(gradleInitArgs('/x/perf.init.gradle'), ['--extra-params', '--init-script /x/perf.init.gradle']);
  const bare = project({ 'package.json': BARE });
  const a = resolveBuild({ platform: 'android', root: bare, extra: ['--no-packager'], baseEnv: base });
  assert.deepEqual(a.argv.slice(-3), ['--extra-params', `--init-script ${script}`, '--no-packager']);
  assert.equal(a.env.PERF_MOCKING, '1');
  assert.ok(!resolveBuild({ platform: 'ios', root: bare }).argv.includes('--extra-params'));
  const expo = project({ 'package.json': EXPO });
  assert.ok(!resolveBuild({ platform: 'android', root: expo }).argv.includes('--extra-params'));
  const custom = resolveBuild({ platform: 'android', root: bare, config: { build: { android: ['./gradlew', 'assembleRelease'] } } });
  assert.deepEqual(custom.argv, ['./gradlew', 'assembleRelease']);
});

test('Expo android: prebuild only when android/ is missing; Gradle installRelease with the init script; extra args follow', () => {
  const fresh = project({ 'package.json': EXPO });
  const a = resolveBuild({ platform: 'android', root: fresh, extra: ['--info'], baseEnv: base });
  assert.deepEqual(a.before, { argv: ['npx', 'expo', 'prebuild', '--platform', 'android', '--no-install'], cwd: fresh });
  assert.deepEqual(a.argv, ['./gradlew', 'installRelease', '--init-script', perfInitScript(), '--info']);
  assert.match(renderBuild(a, 'android'), /first: npx expo prebuild --platform android --no-install/);
  const committed = project({ 'package.json': EXPO, 'android/gradlew': '' });
  assert.equal(expoAndroidGradle(committed).before, undefined);
  assert.equal(resolveBuild({ platform: 'android', root: committed, baseEnv: base }).before, undefined);
  // iOS Expo and custom commands are not Gradle installs
  assert.equal(resolveBuild({ platform: 'ios', root: fresh }).gradleInstall, undefined);
  assert.equal(resolveBuild({ platform: 'android', root: fresh, config: { build: { android: 'make' } } }).before, undefined);
  // perf.config cwd still wins
  assert.equal(resolveBuild({ platform: 'android', root: fresh, config: { build: { cwd: 'x' } } }).cwd, resolve(fresh, 'x'));
});

test('Android guard: several devices need --device (ANDROID_SERIAL from the shell still counts)', () => {
  assert.equal(androidTargetProblem(['emulator-5554'], {}), undefined);
  assert.equal(androidTargetProblem([], {}), undefined);
  assert.equal(androidTargetProblem(['a', 'b'], { ANDROID_SERIAL: 'a' }), undefined);
  assert.match(androidTargetProblem(['emulator-5554', 'R5CT'], {})!, /2 Android devices are connected \(emulator-5554, R5CT\).*perfkit-cli build android --device emulator-5554/);
});

test('Expo android: single-ABI Gradle flag only when the cli passes an ABI', () => {
  const root = project({ 'package.json': EXPO });
  const none = resolveBuild({ platform: 'android', root });
  assert.ok(!none.argv.some((a) => a.startsWith('-PreactNativeArchitectures')));
  const one = resolveBuild({ platform: 'android', root, androidAbi: 'x86_64', extra: ['--info'] });
  assert.deepEqual(one.argv, ['./gradlew', 'installRelease', '--init-script', perfInitScript(), '-PreactNativeArchitectures=x86_64', '--info']);
  assert.ok(!resolveBuild({ platform: 'android', root: project({ 'package.json': BARE }), androidAbi: 'x86_64' }).argv.some((a) => a.startsWith('-Preact')));
});

test('bare React Native iOS: --udid for a simulator, --device for a physical phone (RN CLI matches --udid against simulators only)', () => {
  const root = project({ 'package.json': BARE });
  const argv = (kind: 'simulator' | 'device') => resolveBuild({ platform: 'ios', root, target: { platform: 'ios', kind, id: 'U-1', name: 'x' }, baseEnv: base }).argv;
  assert.deepEqual(argv('simulator').slice(-2), ['--udid', 'U-1']);
  assert.deepEqual(argv('device').slice(-2), ['--device', 'U-1']);
  assert.ok(!argv('device').includes('--udid'));
});

test('runBuildCommand: expo run:ios ends as success once it only streams device logs; other commands pass their status through', async () => {
  const { runBuildCommand, isExpoRunIos } = await import('./build.ts');
  assert.ok(isExpoRunIos(['npx', 'expo', 'run:ios', '--device', 'U']));
  assert.ok(!isExpoRunIos(['npx', 'react-native', 'run-ios']));
  const fake = `console.log('Build Succeeded'); console.log('Logs for your project will appear below.'); setInterval(() => {}, 1000)`;
  const t0 = Date.now();
  // not an expo argv, so the watcher is off for this one: the process exits by itself with its own status
  assert.equal((await runBuildCommand([process.execPath, '-e', 'process.exit(3)'], { cwd: process.cwd(), env: process.env })).status, 3);
  const r = await runBuildCommand([process.execPath, '-e', fake, 'expo', 'run:ios'], { cwd: process.cwd(), env: process.env });
  assert.equal(r.status, 0);
  assert.ok(Date.now() - t0 < 10_000);
});

test('parseBuildArgs: --udid is --device, also after `--`, so it never reaches run-ios', () => {
  assert.deepEqual(parseBuildArgs(['--udid', '00008150-000A5C3421B8C01C']), { device: '00008150-000A5C3421B8C01C', dryRun: false, filters: [], rest: [] });
  assert.deepEqual(parseBuildArgs(['--', '--udid', 'U1', '--mode', 'Debug']), { device: 'U1', dryRun: false, filters: [], rest: ['--mode', 'Debug'] });
  assert.deepEqual(parseBuildArgs(['--', '--device=Hur iPhone']), { device: 'Hur iPhone', dryRun: false, filters: [], rest: [] });
  assert.match(parseBuildArgs(['--udid']) as string, /--udid needs the device/);
});

test('--no-device: Gradle assembles an arm64 APK for bare and Expo apps alike and installs nothing; iOS has no such build', () => {
  assert.equal((parseBuildArgs(['--no-device']) as BuildArgs).noDevice, true);
  assert.match(String(parseBuildArgs(['--no-device', '--device', 'x'])), /does not go with --device/);
  const bare = project({ 'package.json': BARE });
  const b = resolveBuild({ platform: 'android', root: bare, noDevice: true, androidAbi: 'x86_64', baseEnv: base });
  assert.deepEqual(b.argv, ['./gradlew', 'assembleRelease', '--init-script', perfInitScript(), '-PreactNativeArchitectures=arm64-v8a']);
  assert.equal(b.cwd, resolve(bare, 'android'));
  assert.equal(b.env.PERF_MOCKING, '1');
  assert.equal(b.before, undefined, 'a bare app has no prebuild step');
  const expo = resolveBuild({ platform: 'android', root: project({ 'package.json': EXPO }), noDevice: true, baseEnv: base });
  assert.equal(expo.argv[1], 'assembleRelease');
  assert.ok(expo.before);
  const custom = resolveBuild({ platform: 'android', root: bare, noDevice: true, config: { build: { android: 'make' } }, baseEnv: base });
  assert.equal(custom.shell, 'make');
  assert.throws(() => resolveBuild({ platform: 'ios', root: bare, noDevice: true }), /--no-device is for Android only/);
});
