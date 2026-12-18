import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { alternationsError, sameMarginError, waitForError } from './compare-settings.ts';
import type { MetricKey } from './metrics.ts';

/**
 * The env contract of `perfkit-cli build`: `perfkit-cli build` always runs the build command with this variable set. The names are the
 * same for Expo and bare React Native and carry no framework prefix: the app reads it as `process.env.PERF_*`, and
 * the `perfkit-cli/babel` plugin (`perfkit-cli init` adds it to babel.config.js) inlines it at bundle time. Defined once, here.
 */
export const BUILD_ENV = {
  /** `1` in every perf build. */
  mocking: 'PERF_MOCKING',
} as const;

/**
 * Metro's transform cache (Expo and React Native both use `<tmpdir>/metro-cache`) is keyed by file content and
 * the Babel config files, not by env values. A bundle built with `PERF_MOCKING=1` would be served to the next
 * normal build, and the reverse. `perfkit-cli build` empties it before and after the build, so neither direction sees
 * stale inlined values. The cache is disposable: the next build just re-transforms.
 */
export const metroCacheDir = (): string => join(tmpdir(), 'metro-cache');
export function resetMetroCache(dir: string = metroCacheDir()): void {
  // Metro may still be writing into it as the build ends (ENOTEMPTY): retry, and never fail a build over a disposable cache
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    /* the next reset or build overwrites it */
  }
}

export type Platform = 'ios' | 'android';

/** A shell string (run through `sh -c`) or an argv array (spawned directly, no shell). */
export type BuildCommand = string | readonly string[];
export type BuildEntry = BuildCommand | { command: BuildCommand; cwd?: string; env?: Record<string, string> };
export type PerfConfig = {
  /**
   * e2e worker count for `perfkit-cli run` (passed as `--workers`; `--workers` on the command line wins, then this, then `workers` in e2e.config.ts).
   * Perf measures on one device, so keep it at 1; tests with `perf.runs(n)` / `--runs n` refuse more than one.
   */
  workers?: number;
  /** Defaults of `perfkit-cli compare` (its flags win). */
  compare?: {
    /** The commit to compare against: a branch, tag or commit. Default: where HEAD left main. */
    base?: string;
    /**
     * App launches per side, interleaved: `'auto'` (default) or `{ min, max }` stops as soon as the verdicts are decided (3 to 10 pairs
     * unless set); a count (min 3) runs exactly that many.
     */
    alternations?: number | 'auto' | { min?: number; max?: number };
    /** Auto mode: the metrics the stop check waits for (default all); the others are still reported. */
    waitFor?: MetricKey[];
    /** A metric regresses when its p50 is more than this percent worse and the change is significant (default 5). */
    threshold?: number;
    /**
     * Per metric, the percent its whole interval must stay inside to be proven `same` (default: the threshold; cpu 12.5 and jank 10, or the
     * threshold when that is higher). Never changes what counts as a regression.
     */
    sameMargin?: Partial<Record<MetricKey, number>>;
  };
  /** The app start test perfkit-cli runs for a project that has no `performance/*.perf.ts`. */
  startup?: {
    /** The app's own `performance.measure` (or mark) whose end is the first screen's full display, e.g. `'home.lcp'`. Without it only the first paint is measured. */
    full?: string;
  };
  mocks?: {
    /**
     * `perfkit-cli build` regenerates fixtures whose hash changed (with a warning) when true (default); when false it fails and
     * tells you to run `perfkit-cli mocks`.
     */
    autoGenerate?: boolean;
  };
  /**
   * Optional override of HOW to build, per platform. Without it `perfkit-cli build` works the command out itself
   * (always Release): Expo `expo run:<platform>`, bare React Native `react-native run-<platform>`.
   * The device is not here: it is the e2e target's `mobile({ device })` in e2e.config.ts.
   */
  build?: {
    ios?: BuildEntry;
    android?: BuildEntry;
    /** Default working directory for both platforms, relative to the project root. */
    cwd?: string;
    /** Extra env for both platforms (the env contract still wins). */
    env?: Record<string, string>;
  };
};

/** Identity helper for type-checked `perf.config.ts`. */
export function defineConfig(config: PerfConfig): PerfConfig {
  return config;
}

export const CONFIG_FILES = ['perf.config.ts', 'perf.config.mts', 'perf.config.js', 'perf.config.mjs'];

const isCommand = (v: unknown): v is BuildCommand => (typeof v === 'string' && v.trim() !== '') || (Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'string' && x !== ''));
const isEnv = (v: unknown): v is Record<string, string> => typeof v === 'object' && v !== null && !Array.isArray(v) && Object.values(v).every((x) => typeof x === 'string');

/** Throws a message naming the bad key. */
export function validatePerfConfig(value: unknown, file = 'perf.config.ts'): PerfConfig {
  const bad = (msg: string): never => {
    throw new Error(`${file}: ${msg}`);
  };
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return bad('default export must be an object like { build: { ios: "…" } }');
  const config = value as Record<string, unknown>;
  for (const k of Object.keys(config)) {
    if (k === 'device' || k === 'ios' || k === 'android') bad(`"${k}" moved: the device is the e2e target's mobile({ device }) in e2e.config.ts, and perf builds are always Release`);
    if (k !== 'build' && k !== 'mocks' && k !== 'workers' && k !== 'compare' && k !== 'startup') bad(`unknown key "${k}" (known: build, compare, mocks, startup, workers)`);
  }
  if (config.workers !== undefined && !(Number.isInteger(config.workers) && (config.workers as number) >= 1)) bad('workers must be an integer >= 1');
  if (config.compare !== undefined) {
    const c = config.compare as Record<string, unknown>;
    if (typeof c !== 'object' || c === null || Array.isArray(c)) bad('compare must be an object { base?, alternations?, threshold?, sameMargin?, waitFor? }');
    for (const k of Object.keys(c)) if (!['base', 'alternations', 'threshold', 'sameMargin', 'waitFor'].includes(k)) bad(`unknown key "compare.${k}" (known: base, alternations, threshold, sameMargin, waitFor)`);
    if (c.base !== undefined && (typeof c.base !== 'string' || !c.base.trim())) bad('compare.base must be a branch, tag or commit');
    const altError = c.alternations === undefined ? undefined : alternationsError(c.alternations);
    if (altError) bad(altError);
    const waitError = c.waitFor === undefined ? undefined : waitForError(c.waitFor);
    if (waitError) bad(waitError);
    if (c.threshold !== undefined && !(typeof c.threshold === 'number' && c.threshold > 0)) bad('compare.threshold must be a positive number (percent)');
    const marginError = c.sameMargin === undefined ? undefined : sameMarginError(c.sameMargin);
    if (marginError) bad(marginError);
  }
  if (config.startup !== undefined) {
    const s = config.startup as Record<string, unknown>;
    if (typeof s !== 'object' || s === null || Array.isArray(s)) bad('startup must be an object { full? }');
    for (const k of Object.keys(s)) if (k !== 'full') bad(`unknown key "startup.${k}" (known: full)`);
    if (s.full !== undefined && (typeof s.full !== 'string' || !s.full.trim())) bad("startup.full must be the name of an app performance.measure, e.g. 'home.lcp'");
  }
  if (config.mocks !== undefined) {
    const m = config.mocks as Record<string, unknown>;
    if (typeof m !== 'object' || m === null || Array.isArray(m)) bad('mocks must be an object { autoGenerate? }');
    for (const k of Object.keys(m)) if (k !== 'autoGenerate') bad(`unknown key "mocks.${k}" (known: autoGenerate)`);
    if (m.autoGenerate !== undefined && typeof m.autoGenerate !== 'boolean') bad('mocks.autoGenerate must be true or false');
  }
  if (config.build === undefined) return config as PerfConfig;
  const build = config.build as Record<string, unknown>;
  if (typeof build !== 'object' || build === null || Array.isArray(build)) return bad('build must be an object { ios?, android?, cwd?, env? }');
  for (const k of Object.keys(build)) if (!['ios', 'android', 'cwd', 'env'].includes(k)) bad(`unknown key "build.${k}" (known: ios, android, cwd, env)`);
  if (build.cwd !== undefined && typeof build.cwd !== 'string') bad('build.cwd must be a string');
  if (build.env !== undefined && !isEnv(build.env)) bad('build.env must be an object of string values');
  for (const p of ['ios', 'android'] as const) {
    const e = build[p];
    if (e === undefined || isCommand(e)) continue;
    if (typeof e !== 'object' || e === null || Array.isArray(e)) {
      bad(`build.${p} must be a command string, an argv array, or { command, cwd?, env? }`);
      continue;
    }
    const o = e as Record<string, unknown>;
    for (const k of Object.keys(o)) if (!['command', 'cwd', 'env'].includes(k)) bad(`unknown key "build.${p}.${k}" (known: command, cwd, env)`);
    if (!isCommand(o.command)) bad(`build.${p}.command must be a non-empty string or argv array of strings`);
    if (o.cwd !== undefined && typeof o.cwd !== 'string') bad(`build.${p}.cwd must be a string`);
    if (o.env !== undefined && !isEnv(o.env)) bad(`build.${p}.env must be an object of string values`);
  }
  return config as PerfConfig;
}

/** Loads `perf.config.*` from the project root (the e2e runner rejects unknown keys in e2e.config.ts, so perf has its own file). */
export async function loadPerfConfig(root: string): Promise<PerfConfig | undefined> {
  const name = CONFIG_FILES.find((n) => existsSync(join(root, n)));
  if (!name) return undefined;
  (await import('./ts-esm.ts')).treatProjectTsAsEsm();
  const mod = await import(pathToFileURL(join(root, name)).href);
  return validatePerfConfig(mod.default ?? mod, name);
}

/** True when package.json lists `expo` as a dependency. */
export function isExpoProject(root: string): boolean {
  return hasDep(root, 'expo');
}

/** True when package.json lists `react-native` as a dependency. */
export function isReactNativeProject(root: string): boolean {
  return hasDep(root, 'react-native');
}

function hasDep(root: string, name: string): boolean {
  try {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    return Boolean(pkg.dependencies?.[name] || pkg.devDependencies?.[name]);
  } catch {
    return false;
  }
}

/** The Release build perf works out: Expo → `expo run:<platform>`, bare React Native → `react-native run-<platform>`. */
export function defaultBuildArgv(platform: Platform, expo: boolean, target?: BuildTarget): string[] {
  const id = target?.platform === platform ? target.id : undefined;
  // each tool's own way to name the device: Expo `--device <UDID>` (simulator or phone), run-ios `--udid` for a simulator but `--device`
  // for a phone (RN CLI matches --udid against simulators only), run-android `--device <serial>`
  if (expo) return platform === 'ios' ? ['npx', 'expo', 'run:ios', '--configuration', 'Release', ...(id ? ['--device', id] : [])] : ['npx', 'expo', 'run:android', '--variant', 'release'];
  return platform === 'ios' ? ['npx', 'react-native', 'run-ios', '--mode', 'Release', '--no-packager', ...(id ? [target?.kind === 'device' ? '--device' : '--udid', id] : [])] : ['npx', 'react-native', 'run-android', '--mode', 'release', '--no-packager', ...(id ? ['--device', id] : [])];
}

/**
 * Gradle init script shipped in the package (`android/perf.init.gradle`, next to `src/` and `dist/`). It adds the `perf://` intent
 * filter to the merged release manifest, so the app's android/ project needs no edits. Perf builds only.
 */
export const perfInitScript = (): string => fileURLToPath(new URL('../android/perf.init.gradle', import.meta.url));

/**
 * Bare React Native Android: hand the init script to Gradle through `react-native run-android --extra-params`.
 * Expo has no such passthrough (`expo run:android` cannot take Gradle flags), so perf drives Gradle itself there (see
 * `expoAndroidGradle`). A custom `build.android` command owns its own Gradle flags (pass
 * `--init-script <perfkit-cli>/android/perf.init.gradle` yourself) and is left untouched.
 */
export const gradleInitArgs = (script: string = perfInitScript()): string[] => ['--extra-params', `--init-script ${script}`];

/**
 * Expo Android: `expo run:android` has no Gradle passthrough and only prebuilds when android/ is missing, so a config plugin could not
 * tell a perf build from a normal one on an existing android/. perf does the two steps itself: `expo prebuild` when android/ is
 * absent (CNG), then `./gradlew installRelease --init-script …` (builds Release and installs it).
 */
export function expoAndroidGradle(root: string, script: string = perfInitScript(), abi?: string, task: 'installRelease' | 'assembleRelease' = 'installRelease'): { before?: BuildStep; argv: string[]; cwd: string } {
  const cwd = join(root, 'android');
  return {
    before: existsSync(cwd) ? undefined : { argv: ['npx', 'expo', 'prebuild', '--platform', 'android', '--no-install'], cwd: root },
    argv: [process.platform === 'win32' ? 'gradlew.bat' : './gradlew', task, '--init-script', script, ...(abi ? [`-PreactNativeArchitectures=${abi}`] : [])],
    cwd,
  };
}

/** The CPU type an app built without a device is for: what Android phones have, the ones of a device farm included. */
export const PHONE_ABI = 'arm64-v8a';

/** Several Android devices and none named: Gradle would install on all of them and run-android launch on all. Ask for --device. */
export function androidTargetProblem(serials: readonly string[], env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.ANDROID_SERIAL || serials.length <= 1) return undefined;
  return `perfkit-cli build android: ${serials.length} Android devices are connected (${serials.join(', ')}). Name the one to build for and install on, e.g. perfkit-cli build android --device ${serials[0]}`;
}

export const OVERRIDE_EXAMPLE = `// perf.config.ts (project root), optional: only to override the command perf works out itself
export default {
  build: {
    // Any command that makes a Release build with mocking enabled and installs/launches it.
    // It runs with ${BUILD_ENV.mocking}=1 set.
    ios: 'npx react-native run-ios --mode Release',
    android: 'npx react-native run-android --mode release',
    // or an argv array, with cwd/env:
    // ios: { command: ['npx', 'react-native', 'run-ios', '--mode', 'Release'], cwd: '.', env: { RCT_NO_LAUNCH_PACKAGER: '1' } },
  },
};`;

export function missingCommandMessage(platform: Platform): string {
  return `perfkit-cli build ${platform}: this project depends on neither expo nor react-native, so perf cannot work out the build command.\nAdd a perf.config.ts at the project root:\n\n${OVERRIDE_EXAMPLE}\n\nThe build must turn ${BUILD_ENV.mocking} into your app's mocking flag; see "Building" in the perfkit-cli README.`;
}

export type ResolveInput = {
  platform: Platform;
  root: string;
  config?: PerfConfig;
  /** CPU ABI of the Android target (cli.ts reads it over adb); Expo's Gradle build then compiles only that ABI. Omitted: all ABIs. */
  androidAbi?: string;
  /** `--device`, resolved: the default commands are pointed at it; a custom command only gets ANDROID_SERIAL (Android). */
  target?: BuildTarget;
  /** `--no-device`: make the Android app and install it nowhere. A custom command must leave its APK where Gradle does. */
  noDevice?: boolean;
  /** Extra CLI args appended to the command. */
  extra?: string[];
  /** Base environment (default process.env). */
  baseEnv?: NodeJS.ProcessEnv;
};

/** The device `perfkit-cli build --device` builds for: a simulator/phone UDID or an adb serial. */
export type BuildTarget = { platform: Platform; kind: 'simulator' | 'emulator' | 'device'; id: string; name: string };

/** A command run before the main one (spawned directly). */
export type BuildStep = { argv: string[]; cwd: string };

export type ResolvedBuild = {
  /** Runs first when set (Expo Android: `expo prebuild` when android/ is missing). */
  before?: BuildStep;
  /** True when the command installs through Gradle, which targets every connected device (see `androidTargetProblem`). */
  gradleInstall?: boolean;
  source: 'config' | 'expo-default' | 'react-native-default';
  /** Spawned with `shell: true` when `shell` is set (string commands), directly otherwise. */
  argv: string[];
  shell?: string;
  cwd: string;
  /** Full env for the child. */
  env: NodeJS.ProcessEnv;
  /** iOS with an ios/Podfile: `pod install` ran with PERFKIT_LAB=1 (the SDK's lab mode); this Podfile.lock is put back after the build. */
  podfileLock?: string;
  /** Only what perf adds (config env + contract), for printing. */
  added: Record<string, string>;
  /** Printable command line. */
  display: string;
};

const SAFE = /^[A-Za-z0-9_@%+=:,./-]+$/;
export const shellQuote = (s: string): string => (SAFE.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

/** Env the contract sets. */
export function contractEnv(): Record<string, string> {
  return { [BUILD_ENV.mocking]: '1' };
}

/** Env of an iOS perf build: the SDK's lab-mode compile flag, and the locale CocoaPods needs. */
export function labBuildEnv(): Record<string, string> {
  return { PERFKIT_LAB: '1', LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8' }; // LC_ALL beats LANG, so a shell's LC_ALL=C would still break pod install
}

/**
 * `pod install` with PERFKIT_LAB rewrites Podfile.lock's checksums. Reads the file now and returns a function that puts it back
 * (or removes it when there was none), so a perf build never leaves the project's lockfile modified.
 */
export function snapshotPodfileLock(path: string): () => void {
  const had = existsSync(path);
  const content = had ? readFileSync(path) : undefined;
  return () => {
    if (content) writeFileSync(path, content);
    else rmSync(path, { force: true });
  };
}

export function resolveBuild(input: ResolveInput): ResolvedBuild {
  const { platform, root, config, target, extra = [], baseEnv = process.env, noDevice = false } = input;
  const androidAbi = noDevice ? PHONE_ABI : input.androidAbi;
  if (noDevice && platform === 'ios') throw new Error('perfkit-cli build ios: --no-device is for Android only; an iOS perf build needs the simulator or phone it is for (--device)');
  const entry = config?.build?.[platform];
  const obj = entry && typeof entry === 'object' && !Array.isArray(entry) && 'command' in entry ? (entry as Exclude<BuildEntry, BuildCommand>) : undefined;
  const command: BuildCommand | undefined = obj ? obj.command : (entry as BuildCommand | undefined);

  let source: ResolvedBuild['source'];
  let argv: string[];
  let shell: string | undefined;
  let display: string;
  let before: BuildStep | undefined;
  let defaultCwd = root;
  let gradleInstall = false;
  if (command !== undefined) {
    source = 'config';
    if (typeof command === 'string') {
      shell = [command, ...extra.map(shellQuote)].join(' ');
      argv = [shell];
      display = shell;
    } else {
      argv = [...command, ...extra];
      display = argv.map(shellQuote).join(' ');
    }
  } else if (isExpoProject(root) || isReactNativeProject(root)) {
    const expo = isExpoProject(root);
    source = expo ? 'expo-default' : 'react-native-default';
    // `react-native run-android` always installs, so without a device a bare app goes through Gradle too, as Expo does anyway
    if (platform === 'android' && (expo || noDevice)) {
      const g = expoAndroidGradle(root, undefined, androidAbi, noDevice ? 'assembleRelease' : 'installRelease');
      if (expo) before = g.before;
      defaultCwd = g.cwd;
      gradleInstall = !noDevice;
      argv = [...g.argv, ...extra];
    } else {
      // run-android without a device launches on EVERY connected one (failing where it did not install): always name it when known
      argv = [...defaultBuildArgv(platform, expo, target), ...(platform === 'android' ? gradleInitArgs() : []), ...extra];
    }
    display = argv.map(shellQuote).join(' ');
  } else {
    throw new Error(missingCommandMessage(platform));
  }

  const cwdRaw = obj?.cwd ?? config?.build?.cwd;
  const cwd = cwdRaw === undefined ? defaultCwd : isAbsolute(cwdRaw) ? cwdRaw : resolve(root, cwdRaw);
  // Gradle installs on the ANDROID_SERIAL device (Expo's gradlew, a custom command): the one --device names
  const serialEnv: Record<string, string> = target?.platform === 'android' && platform === 'android' ? { ANDROID_SERIAL: target.id } : {};
  // iOS: build the perfkit-sdk in lab mode (the app only streams when perfkit-cli also gives it a sink address at launch). pod install
  // reads PERFKIT_LAB and wants a UTF-8 locale. Expo without ios/ (prebuild creates it) has no Podfile yet: its own build runs pods.
  const podfile = join(root, 'ios', 'Podfile');
  const lab = platform === 'ios' && existsSync(podfile);
  if (lab) before = { argv: ['pod', 'install'], cwd: join(root, 'ios') };
  const added: Record<string, string> = { ...(config?.build?.env ?? {}), ...(obj?.env ?? {}), ...serialEnv, ...contractEnv(), ...(platform === 'ios' ? labBuildEnv() : {}) };
  return { before, ...(lab ? { podfileLock: join(root, 'ios', 'Podfile.lock') } : {}), gradleInstall: gradleInstall || undefined, source, argv, shell, cwd, env: { ...baseEnv, ...added }, added, display };
}

export function renderBuild(r: ResolvedBuild, platform: Platform): string {
  const lines = [`perfkit-cli build ${platform} (${({ config: 'perf.config', 'expo-default': 'expo default', 'react-native-default': 'react-native default' })[r.source]})`, `  cwd: ${r.cwd}`, `  command: ${r.display}`, ...(r.before ? [`  first: ${r.before.argv.map(shellQuote).join(' ')} (cwd ${r.before.cwd})`] : []), '  env:'];
  for (const [k, v] of Object.entries(r.added)) lines.push(`    ${k}=${v}`);
  return lines.join('\n');
}

/** `expo run:ios` on a phone builds and installs, then stays attached to stream the device's logs until it is stopped. */
export const EXPO_ATTACHED = /Logs for your project will appear below/;
export const isExpoRunIos = (argv: readonly string[]): boolean => argv.includes('expo') && argv.includes('run:ios');

/**
 * Runs the build command; for `expo run:ios` it ends the process once the build is done and the app installed (the log-streaming
 * line appears), as success. Everything else runs as before. Resolves with the exit status.
 */
export async function runBuildCommand(argv: readonly string[], opts: { cwd: string; env: NodeJS.ProcessEnv }): Promise<{ status: number | null; error?: Error }> {
  const { spawn } = await import('node:child_process');
  const watch = isExpoRunIos(argv);
  return new Promise((resolve) => {
    const child = spawn(argv[0], argv.slice(1), { cwd: opts.cwd, env: opts.env, stdio: ['inherit', watch ? 'pipe' : 'inherit', 'inherit'] });
    let attached = false;
    child.stdout?.on('data', (b: Buffer) => {
      process.stdout.write(b);
      if (!attached && EXPO_ATTACHED.test(b.toString())) {
        attached = true;
        console.log('\nperfkit-cli build: the app is built and installed; stopping expo run:ios (it would only stream device logs).');
        child.kill('SIGINT');
      }
    });
    child.on('error', (error) => resolve({ status: null, error }));
    child.on('exit', (code) => resolve({ status: attached ? 0 : code }));
  });
}
