/**
 * Moving a built app on and off a device for `perfkit-cli compare`.
 *
 * Base and head share a bundle id, so only one can be installed. Instead of rebuilding per alternation (minutes), each build is captured
 * once, right after `perfkit-cli build` installed it, and every alternation re-installs the captured binary in place (seconds). An in-place
 * install keeps the app's data container, so nothing but the binary changes between launches; what the contract's
 * `perf.environment({ install })` does to app data per run stays as configured.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';

export type CompareDevice = { platform: 'ios' | 'android'; kind: 'simulator' | 'emulator' | 'device'; id: string; name: string };

/** A built app, saved: an `.app` directory (iOS) or the apk files of one install (Android). */
export type Artifact = { platform: 'ios' | 'android'; paths: string[] };

type Exec = (cmd: string, args: string[], timeoutMs?: number) => { status: number | null; stdout: string; stderr: string };
const defaultExec: Exec = (cmd, args, timeoutMs) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: timeoutMs });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? (r.error?.message ?? '') };
};

const output = (r: ReturnType<Exec>): string => (r.stderr || r.stdout).trim();
const failed = (what: string, cmd: string, args: string[], r: ReturnType<Exec>): Error =>
  new Error(`${what} failed: ${cmd} ${args.join(' ')}\n${output(r).slice(0, 600)}`);

function must(exec: Exec, cmd: string, args: string[], what: string): string {
  const r = exec(cmd, args);
  if (r.status !== 0) throw failed(what, cmd, args, r);
  return r.stdout;
}

/**
 * What adb prints when it loses the device, rather than the device refusing a command. Device farms
 * reach their phones through a proxied adb, whose connection can drop for seconds in the middle of a run.
 */
const LOST_DEVICE = /^(?:adb(?:\.orig)?: )?(?:error: )?(?:protocol fault|device offline|device '[^']*' not found|no devices\/emulators found|closed$)/m;

/** Whether a failure's output says that adb lost the device, so running again could work. */
export const lostDevice = (output: string): boolean => LOST_DEVICE.test(output);

/** Tries of one adb command whose device dropped away: a farm's dropped connection usually comes back within seconds. */
const ADB_TRIES = 3;
/** How long to wait for a lost device before trying again anyway; `adb wait-for-device` alone would wait forever. */
const DEVICE_BACK_MS = 60_000;

/**
 * Runs an adb command that is safe to repeat, such as reinstalling the same apk or reading a file. When adb loses the device, it waits
 * for the device to come back and runs the command again. Returns the last result: a success, another failure, or a lost device on every try.
 */
function adb(exec: Exec, device: CompareDevice, args: string[]): ReturnType<Exec> {
  for (let tried = 1; ; tried++) {
    const r = exec('adb', ['-s', device.id, ...args]);
    if (r.status === 0 || tried === ADB_TRIES || !lostDevice(output(r))) return r;
    exec('adb', ['-s', device.id, 'wait-for-device'], DEVICE_BACK_MS);
  }
}

/** `adb`, throwing as `must` does when the command still fails. */
function mustAdb(exec: Exec, device: CompareDevice, args: string[], what: string): string {
  const r = adb(exec, device, args);
  if (r.status !== 0) throw failed(what, 'adb', ['-s', device.id, ...args], r);
  return r.stdout;
}

/** The apk paths `adb shell pm path <id>` prints (`package:/data/app/.../base.apk`, one per split). */
export function parsePmPaths(out: string): string[] {
  return out.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('package:')).map((l) => l.slice('package:'.length));
}

/** Where cached builds of a repository live: `~/.perfkit/compare/<id>/artifacts/<key>/`. */
export const artifactDir = (base: string, key: string): string => join(base, 'artifacts', key);

/** The newest `<name>.app` under Xcode's DerivedData `Release-iphoneos` built since `since` (ms) whose Info.plist says `appId`: where a phone build lands (a phone's app cannot be read back). */
export function findDeviceApp(appId: string, since: number, exec: Exec = defaultExec, derivedData = join(homedir(), 'Library', 'Developer', 'Xcode', 'DerivedData')): string | undefined {
  const hits: { path: string; mtime: number }[] = [];
  let projects: string[] = [];
  try {
    projects = readdirSync(derivedData);
  } catch {}
  for (const p of projects) {
    const products = join(derivedData, p, 'Build', 'Products', 'Release-iphoneos');
    let apps: string[] = [];
    try {
      apps = readdirSync(products).filter((f) => f.endsWith('.app'));
    } catch {}
    for (const a of apps) {
      const path = join(products, a);
      const mtime = statSync(path).mtimeMs;
      const id = exec('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIdentifier', join(path, 'Info.plist')]).stdout.trim();
      if (mtime >= since && id === appId) hits.push({ path, mtime });
    }
  }
  return hits.sort((a, b) => b.mtime - a.mtime)[0]?.path;
}

/** Saves what `perfkit-cli build` just installed on the device into `dir`. `since`: when that build started (ms). */
export function captureInstalled(device: CompareDevice, appId: string, dir: string, since: number, exec: Exec = defaultExec): Artifact {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  if (device.platform === 'android') {
    const remote = parsePmPaths(must(exec, 'adb', ['-s', device.id, 'shell', 'pm', 'path', appId], 'reading the installed app'));
    if (!remote.length) throw new Error(`${appId} is not installed on ${device.name}`);
    const paths = remote.map((r, i) => {
      const local = join(dir, `${i}-${r.split('/').pop()}`);
      must(exec, 'adb', ['-s', device.id, 'pull', r, local], 'pulling the apk');
      return local;
    });
    return { platform: 'android', paths };
  }
  const local = join(dir, `${appId}.app`);
  if (device.kind === 'simulator') {
    const container = must(exec, 'xcrun', ['simctl', 'get_app_container', device.id, appId, 'app'], 'locating the installed app').trim();
    cpSync(container, local, { recursive: true, verbatimSymlinks: true });
  } else {
    const found = findDeviceApp(appId, since - 2000, exec);
    if (!found) throw new Error(`could not find the ${appId} build for ${device.name} in Xcode's DerivedData (Release-iphoneos)`);
    cpSync(found, local, { recursive: true, verbatimSymlinks: true });
  }
  return { platform: 'ios', paths: [local] };
}

type ApkOutput = { applicationId?: string; elements?: { outputFile?: string; filters?: { filterType?: string; value?: string }[] }[] };

/** The APK of `appId` that Gradle's last release build left under `<androidDir>/<module>/build/outputs/apk`, told apart by the record Gradle writes next to it. */
export function findBuiltApk(androidDir: string, appId: string): string {
  const records = existsSync(androidDir)
    ? readdirSync(androidDir).flatMap((module) => {
        const outputs = join(androidDir, module, 'build', 'outputs', 'apk');
        return existsSync(outputs) ? (readdirSync(outputs, { recursive: true }) as string[]).filter((f) => basename(f) === 'output-metadata.json').map((f) => join(outputs, f)) : [];
      })
    : [];
  const apks = records.flatMap((record) => {
    const output = JSON.parse(readFileSync(record, 'utf8')) as ApkOutput;
    if (output.applicationId !== appId) return [];
    // per-ABI builds write one APK each: the phones perf builds are for are arm64, or the single APK that holds every ABI
    const abi = (e: NonNullable<ApkOutput['elements']>[number]) => e.filters?.find((f) => f.filterType === 'ABI')?.value;
    return (output.elements ?? []).filter((e) => e.outputFile && [undefined, 'arm64-v8a'].includes(abi(e))).map((e) => join(dirname(record), e.outputFile!));
  }).filter((f) => existsSync(f)).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  if (!apks.length) throw new Error(`the build left no APK of ${appId} under ${androidDir}`);
  if (/-unsigned\.apk$/.test(apks[0])) throw new Error(`${apks[0]} is not signed, so no phone installs it: give the release build type a signingConfig (the debug keystore is enough for perf builds)`);
  return apks[0];
}

/** Saves the APK a build made without a device into `dir`. */
export function captureBuilt(androidDir: string, appId: string, dir: string): Artifact {
  const apk = findBuiltApk(androidDir, appId);
  return copyArtifact({ platform: 'android', paths: [apk] }, dir);
}

/** Copies a build into an emptied `dir`. */
export function copyArtifact(art: Artifact, dir: string): Artifact {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const paths = art.paths.map((from) => {
    const to = join(dir, basename(from));
    cpSync(from, to, { recursive: true, verbatimSymlinks: true });
    return to;
  });
  return { platform: art.platform, paths };
}

export const artifactExists = (a: Artifact): boolean => a.paths.length > 0 && a.paths.every((p) => existsSync(p));

/** A finished build given by path: an `.apk`, a directory of split apks, or an iOS `.app`. Throws with what is wrong with the path. */
export function appArtifact(path: string): Artifact {
  if (!existsSync(path)) throw new Error(`${path} does not exist`);
  const isDirectory = statSync(path).isDirectory();
  if (isDirectory && path.endsWith('.app')) return { platform: 'ios', paths: [path] };
  if (!isDirectory && path.endsWith('.apk')) return { platform: 'android', paths: [path] };
  const splits = isDirectory ? readdirSync(path).filter((f) => f.endsWith('.apk')).sort() : [];
  if (splits.length) return { platform: 'android', paths: splits.map((f) => join(path, f)) };
  throw new Error(`${path} is not an app that can be installed: pass an .apk, a directory with the split .apk files, or an iOS .app`);
}

const sha256 = (file: string): string => createHash('sha256').update(readFileSync(file)).digest('hex');

/** Every file of a build (an `.app` is a directory), sorted, relative to its own path. */
const artifactFiles = (path: string): string[] =>
  statSync(path).isDirectory() ? readdirSync(path, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name)).sort() : [path];

/** Identity of a build: the same files give the same hash wherever they are. */
export function artifactHash(art: Artifact): string {
  const h = createHash('sha256');
  for (const path of art.paths) for (const file of artifactFiles(path)) h.update(`${file.slice(path.length)}\0${sha256(file)}\n`);
  return h.digest('hex');
}

/** Installs a captured build over the installed one (data container kept) and makes sure the app is not running. */
export function installArtifact(device: CompareDevice, appId: string, art: Artifact, exec: Exec = defaultExec): void {
  if (device.platform === 'android') {
    exec('adb', ['-s', device.id, 'shell', 'am', 'force-stop', appId]);
    mustAdb(exec, device, ['install-multiple', '-r', '-d', ...art.paths], 'installing the apk');
    return;
  }
  if (device.kind === 'simulator') {
    exec('xcrun', ['simctl', 'terminate', device.id, appId]);
    must(exec, 'xcrun', ['simctl', 'install', device.id, art.paths[0]], 'installing the app');
  } else {
    must(exec, 'xcrun', ['devicectl', 'device', 'install', 'app', '--device', device.id, art.paths[0]], 'installing the app');
  }
}

/**
 * Makes sure `appId` on the device is this build. Installing an app with another id succeeds, and the launches would then measure whatever
 * `appId` was there before. Android compares the installed apks with the files; iOS reads the id of the `.app`.
 */
export function verifyInstalled(device: CompareDevice, appId: string, art: Artifact, exec: Exec = defaultExec): void {
  if (device.platform === 'ios') {
    const id = must(exec, '/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIdentifier', join(art.paths[0], 'Info.plist')], 'reading the app id').trim();
    if (id !== appId) throw new Error(`${art.paths[0]} is '${id}', but e2e.config.ts measures '${appId}'`);
    return;
  }
  // `pm path` fails for an app that is not installed, which the check below reports; a lost device is not that.
  const paths = adb(exec, device, ['shell', 'pm', 'path', appId]);
  if (paths.status !== 0 && lostDevice(output(paths))) throw failed('reading the installed app', 'adb', ['-s', device.id, 'shell', 'pm', 'path', appId], paths);
  const remote = parsePmPaths(paths.stdout);
  const installed = remote.map((p) => mustAdb(exec, device, ['shell', 'sha256sum', `'${p}'`], 'reading the installed app').trim().split(/\s/)[0]);
  const expected = art.paths.map(sha256);
  if (installed.sort().join() !== expected.sort().join()) throw new Error(`after installing ${art.paths.join(', ')}, '${appId}' on ${device.name} is ${remote.length ? 'another build' : 'not installed'}: is it the app e2e.config.ts measures?`);
}
