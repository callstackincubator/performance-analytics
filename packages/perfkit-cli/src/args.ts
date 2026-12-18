import { MIN_ALTERNATIONS } from './compare-settings.ts';

export type MocksArgs = { files: string[]; grep?: string; prune: boolean };

/** Parses `perfkit-cli mocks` arguments; returns an error message string on bad input. */
export function parseMocksArgs(argv: string[]): MocksArgs | string {
  const out: MocksArgs = { files: [], prune: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--prune') out.prune = true;
    else if (a === '--grep') {
      const v = argv[++i];
      if (!v || v.startsWith('--')) return '--grep needs a title';
      out.grep = v;
    } else if (a.startsWith('--grep=')) out.grep = a.slice(7);
    else if (a.startsWith('--')) return `unknown option ${a}`;
    else out.files.push(a);
  }
  if (out.prune && (out.files.length || out.grep)) return '--prune needs every contract to know what is unused, so it cannot be combined with files or --grep';
  return out;
}

/** `filters`: bare words before `--` select which perf tests (file name or title substring) get bundled. */
export type BuildArgs = { /** `--device <name|UDID|serial|AVD>`: the device to build for and install on. */ device?: string; /** `--no-device`: build and keep the app, install it nowhere. */ noDevice?: true; dryRun: boolean; filters: string[]; rest: string[] };

/** Parses `perfkit-cli build <platform>` flags; anything unrecognised is passed through to the build command. */
const DEVICE_FLAG = /^--(device|udid)(=|$)/;

/**
 * `--device <name|udid|serial>` and its alias `--udid` name the device to build for (looked up like perf.device). Either spelling is
 * also lifted out of the passthrough after `--`, so `yarn perf:build -- --udid <id>` is the same as `--device <id>`: the raw flag
 * would otherwise reach `react-native run-ios`, whose `--udid` only matches simulators.
 */
export function parseBuildArgs(argv: string[]): BuildArgs | string {
  const out: BuildArgs = { dryRun: false, filters: [], rest: [] };
  const take = (a: string, next: string | undefined): { value?: string; used: boolean } => {
    if (a.includes('=')) return { value: a.slice(a.indexOf('=') + 1), used: false };
    return next?.startsWith('-') || next === undefined ? { used: false } : { value: next, used: true };
  };
  const needs = (flag: string) => `${flag} needs the device to build for: a name, UDID, adb serial or AVD name (e.g. ${flag} "iPhone 17 Pro", ${flag} emulator-5554)`;
  let passthrough = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--' && !passthrough) {
      passthrough = true;
      continue;
    }
    const m = DEVICE_FLAG.exec(a);
    if (m) {
      const { value, used } = take(a, argv[i + 1]);
      if (!value?.trim()) return needs(`--${m[1]}`);
      if (used) i++;
      out.device = value.trim();
    } else if (passthrough) out.rest.push(a);
    else if (a === '--dry-run') out.dryRun = true;
    else if (a === '--no-device') out.noDevice = true;
    else if (a.startsWith('-')) out.rest.push(a);
    else out.filters.push(a);
  }
  if (out.noDevice && out.device) return '--no-device builds without a device, it does not go with --device';
  return out;
}

export type InitArgs = {
  dryRun: boolean;
  yes: boolean;
  wiring?: string;
  apiUrl?: string;
  mocking?: boolean;
  platforms?: ('ios' | 'android')[];
  device?: string;
  devices: { ios?: string; android?: string };
  entry?: string;
  skill?: boolean;
};

export const INIT_USAGE = `usage: perfkit-cli init [options]
  --yes, -y                  accept every default, ask nothing (also the behaviour without a TTY)
  --dry-run                  print the plan, write and install nothing
  --api-url <url>            API origin the interceptor answers for (no default: API_BASE is left empty)
  --mocking | --no-mocking   wire the interceptor into the app (default: yes)
  --skill | --no-skill       install/refresh the perfkit-cli agent skill in .agents/skills/perfkit-cli (default: yes)
  --platforms <ios,android>  platforms to set up (default: the e2e targets' platforms)
  --device <name>            device for every chosen platform, written into that target's mobile({ device }) in e2e.config.ts
                             unless it already has one (default: the first booted simulator/emulator or connected device)
  --ios-device <name>        same, for ios only
  --android-device <name>    same, for android only
  --entry <file>             file that gets the wiring import (default: index.js, App.tsx or the Expo layout)
  --wiring <path>            where to write the wiring file (default src/api/mocking/index.ts)`;

/** Parses `perfkit-cli init` flags; returns an error message string on bad input. */
export function parseInitArgs(argv: string[]): InitArgs | string {
  const out: InitArgs = { dryRun: false, yes: false, devices: {} };
  const value = (i: number, flag: string): string | undefined => {
    const v = argv[i + 1];
    return v === undefined || (v.startsWith('--') && v.length > 2) ? undefined : v;
  };
  for (let i = 0; i < argv.length; i++) {
    let a = argv[i];
    let inline: string | undefined;
    const eq = a.startsWith('--') ? a.indexOf('=') : -1;
    if (eq !== -1) [a, inline] = [a.slice(0, eq), a.slice(eq + 1)];
    const need = (): string | undefined => {
      if (inline !== undefined) return inline;
      const v = value(i, a);
      if (v !== undefined) i++;
      return v;
    };
    switch (a) {
      case '--dry-run': out.dryRun = true; break;
      case '--yes': case '-y': out.yes = true; break;
      case '--mocking': out.mocking = true; break;
      case '--no-mocking': out.mocking = false; break;
      case '--skill': out.skill = true; break;
      case '--no-skill': out.skill = false; break;
      case '--ios-build': case '--android-build':
        return `${a} is gone: perfkit-cli build works the Release command out itself (Expo or bare React Native); override it in perf.config.ts \`build\` if you must`;
      case '--wiring': case '--api-url': case '--device': case '--ios-device': case '--android-device': case '--entry': case '--platforms': case '--platform': {
        const v = need();
        if (!v) return `${a} needs a value`;
        if (a === '--wiring') out.wiring = v;
        else if (a === '--api-url') out.apiUrl = v;
        else if (a === '--device') out.device = v;
        else if (a === '--ios-device') out.devices.ios = v;
        else if (a === '--android-device') out.devices.android = v;
        else if (a === '--entry') out.entry = v;
        else {
          const list = v.split(',').map((p) => p.trim()).filter(Boolean);
          const bad = list.find((p) => p !== 'ios' && p !== 'android');
          if (bad || !list.length) return `${a} takes ios, android or ios,android (got '${v}')`;
          out.platforms = [...new Set([...(out.platforms ?? []), ...(list as ('ios' | 'android')[])])];
        }
        break;
      }
      default:
        return `unexpected argument ${argv[i]}`;
    }
  }
  if (out.apiUrl !== undefined) {
    const e = validateApiUrl(out.apiUrl);
    if (e) return e;
  }
  return out;
}

/** Error message for a bad API base URL, else undefined. */
export function validateApiUrl(url: string): string | undefined {
  return /^https?:\/\/[^/\s]+(\/\S*)?$/.test(url.trim()) ? undefined : `API url '${url}' must look like https://api.yourapp.com`;
}

/** `e2e run` flags that take a separate value (`--flag value`); `--flag=value` needs no entry. */
const E2E_VALUE_FLAGS = new Set(['--config', '--target', '--tag', '--tag-mode', '--exclude-tag', '--grep', '--grep-invert', '--shard', '--agent', '--workers', '--retries', '--max-failures', '--repeat-each', '--reporter', '--output']);
/** `--trace` / `--video` take a value only when the next word is one of these. */
const E2E_MODE_FLAGS = new Set(['--trace', '--video']);
const E2E_MODES = new Set(['off', 'on', 'retain-on-failure', 'on-first-retry', 'on-all-retries']);

/** True when `perfkit-cli run`'s arguments name test files (any positional that is not a flag's value). */
export function e2eFilesGiven(argv: string[]): boolean {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') return i + 1 < argv.length;
    if (!a.startsWith('-')) return true;
    if (a.includes('=')) continue;
    if (E2E_VALUE_FLAGS.has(a)) i++;
    else if (E2E_MODE_FLAGS.has(a) && E2E_MODES.has(argv[i + 1])) i++;
  }
  return false;
}

export type DoctorArgs = { device?: string; platform?: 'ios' | 'android'; json: boolean };

export const DOCTOR_USAGE = 'usage: perfkit-cli doctor [--platform ios|android] [--device <id|name>] [--json]   # read-only: what perfkit-cli can control on a device; with several devices and no --device, lists them';

/** Parses `perfkit-cli doctor` flags; returns an error message string on bad input. */
export function parseDoctorArgs(argv: string[]): DoctorArgs | string {
  const out: DoctorArgs = { json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') out.json = true;
    else if (a === '--device') {
      const v = argv[++i];
      if (!v || v.startsWith('--')) return '--device needs a device id';
      out.device = v;
    } else if (a.startsWith('--device=')) out.device = a.slice(9) || undefined;
    else if (a === '--platform' || a.startsWith('--platform=')) {
      const v = a.includes('=') ? a.slice(11) : argv[++i];
      if (v !== 'ios' && v !== 'android') return '--platform must be ios or android';
      out.platform = v;
    } else return `unexpected argument ${a}`;
  }
  return out;
}

export const ENV_USAGE = `usage: perfkit-cli env plan <file.perf.ts> --platform ios|android [--target device|simulator|emulator]   # print what perf.environment() will do per option on that target: set, check, checklist or unsupported; runs nothing\n       perfkit-cli env apply --device <serial> [--options <json>] [--out <dir>]\n       perfkit-cli env restore --device <serial> [--out <dir>]\n  internal, Android only. --options: {"network":"offline","lowPower":"off","screen":"awake","doNotDisturb":true,"otherApps":"closed","install":"clear-data","appId":"com.x","apk":"/path.apk"}\n  --out: where the snapshot file (env-snapshot.json) lives (default .perfkit/env/<serial>)`;
export type EnvArgs = { action: 'apply' | 'restore'; device: string; options?: string; out?: string };
export type EnvPlanArgs = { action: 'plan'; file: string; platform: 'ios' | 'android'; target: 'device' | 'simulator' | 'emulator' };

/** Parses `perfkit-cli env plan|apply|restore` flags; returns an error message string on bad input. */
export function parseEnvArgs(argv: string[]): EnvArgs | EnvPlanArgs | string {
  const [action, ...rest] = argv;
  if (action === 'plan') return parseEnvPlanArgs(rest);
  if (action !== 'apply' && action !== 'restore') return 'expected plan, apply or restore';
  const out: Partial<EnvArgs> = { action };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    const key = a === '--device' ? 'device' : a === '--options' ? 'options' : a === '--out' ? 'out' : undefined;
    if (!key) return `unexpected argument ${a}`;
    const v = rest[++i];
    if (!v || (v.startsWith('--') && key !== 'options')) return `${a} needs a value`;
    out[key] = v;
  }
  if (!out.device) return '--device <serial> is required';
  return out as EnvArgs;
}

const PLAN_TARGETS: Record<'ios' | 'android', readonly string[]> = { ios: ['device', 'simulator'], android: ['device', 'emulator'] };

/** `env plan <file> --platform ios|android [--target device|simulator|emulator]`; the target defaults to a physical device. */
function parseEnvPlanArgs(argv: string[]): EnvPlanArgs | string {
  let file: string | undefined;
  let platform: string | undefined;
  let target: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const flag = a.split('=')[0];
    if (flag === '--platform' || flag === '--target') {
      const v = a.includes('=') ? a.slice(flag.length + 1) : argv[++i];
      if (!v || v.startsWith('--')) return `${flag} needs a value`;
      if (flag === '--platform') platform = v;
      else target = v;
    } else if (a.startsWith('-')) return `unexpected argument ${a}`;
    else if (file) return `unexpected argument ${a}`;
    else file = a;
  }
  if (!file) return 'plan needs a contract file, e.g. performance/home.perf.ts';
  if (platform !== 'ios' && platform !== 'android') return '--platform ios|android is required';
  const t = target ?? 'device';
  if (!PLAN_TARGETS[platform].includes(t)) return `--target for ${platform} must be ${PLAN_TARGETS[platform].join(' or ')}, got ${t}`;
  return { action: 'plan', file, platform, target: t as EnvPlanArgs['target'] };
}

/** `e2e run` flags that narrow the selection; the same ones `e2e list` accepts (`--flag=value` forms stay one word). */
const SELECTION_FLAGS = new Set(['--config', '--target', '--tag', '--tag-mode', '--exclude-tag', '--grep', '--grep-invert', '--changed-since', '--shard']);
const SELECTION_SWITCHES = new Set(['--last-failed']);

/** Keeps the files and selection flags of `perfkit-cli run`'s arguments, so `e2e list` prints exactly the tests the run would select. */
export function selectionArgs(argv: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      out.push(...argv.slice(i));
      break;
    }
    const name = a.split('=')[0];
    if (SELECTION_SWITCHES.has(a)) out.push(a);
    else if (SELECTION_FLAGS.has(name)) {
      out.push(a);
      if (!a.includes('=') && i + 1 < argv.length) out.push(argv[++i]);
    } else if (!a.startsWith('-')) out.push(a);
    else if (!a.includes('=') && E2E_VALUE_FLAGS.has(a)) i++; // a run-only flag's value
    else if (E2E_MODE_FLAGS.has(a) && E2E_MODES.has(argv[i + 1])) i++;
  }
  return out;
}

/**
 * `perfkit-cli run` drives exactly one e2e target. Returns an error message (naming the targets from e2e.config.ts) when `--target` is
 * missing, lists several, or names an unknown target; undefined when it is one known target. `known` empty: the names could not be read, any one name is accepted.
 */
export function targetProblem(argv: readonly string[], known: readonly string[]): string | undefined {
  const given: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--') break;
    if (argv[i] === '--target') {
      const v = argv[i + 1];
      if (v !== undefined && !v.startsWith('-')) given.push(...v.split(','));
      i++;
    } else if (argv[i].startsWith('--target=')) given.push(...argv[i].slice(9).split(','));
  }
  const names = given.map((s) => s.trim()).filter(Boolean);
  const list = known.length ? `Targets in e2e.config.ts: ${known.join(', ')}.` : 'Name a target from e2e.config.ts.';
  const example = `perfkit-cli run --target ${known[0] ?? '<name>'}`;
  if (!names.length) return `perfkit-cli run needs exactly one --target (a perf run measures one target at a time). ${list} Example: ${example}`;
  if (names.length > 1) return `perfkit-cli run takes one --target, got ${names.join(', ')}: run each target on its own. ${list}`;
  if (known.length && !known.includes(names[0])) return `perfkit-cli run: unknown --target '${names[0]}'. ${list}`;
  return undefined;
}

/** `perfkit-cli run`'s arguments without the test files (positionals and anything after `--`), flags and their values kept. */
export function withoutFiles(argv: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') break;
    if (!a.startsWith('-')) continue;
    out.push(a);
    if (a.includes('=')) continue;
    if (E2E_VALUE_FLAGS.has(a) && i + 1 < argv.length) out.push(argv[++i]);
    else if (E2E_MODE_FLAGS.has(a) && E2E_MODES.has(argv[i + 1])) out.push(argv[++i]);
  }
  return out;
}

type BuiltFrom = { ref: string; sha: string; app?: true; dirty?: boolean };

/** Two finished builds. `builtFrom`: what reports call them instead of their paths, e.g. the commits they were built from. */
export type AppPaths = { base: string; head: string; builtFrom?: { base: BuiltFrom; head: BuiltFrom } };

export type CompareArgs = {
  platform?: 'ios' | 'android';
  /** Contract file names or title substrings (as `perfkit-cli build`); none = every contract. */
  filters: string[];
  base?: string;
  /** Two finished builds to compare instead of building the base commit and the working tree. */
  apps?: AppPaths;
  /** A count (fixed), or 'auto' (adaptive: between the configured min and max). */
  alternations?: number | 'auto';
  threshold?: number;
  device?: string;
  json: boolean;
  rebuild: boolean;
  cleanup: boolean;
  /** Also cache the head build as the base build of its commit, for later compares whose base that commit is. */
  cacheHead: boolean;
};

export const COMPARE_USAGE = `usage: perfkit-cli compare [ios|android] [test filters...] [--base <ref>] [--alternations <n|auto>] [--threshold <pct>] [--device <device>] [--json] [--rebuild] [--cleanup] [--cache-head]
       perfkit-cli compare --base-app <path> --head-app <path> [test filters...] [--alternations <n|auto>] [--threshold <pct>] [--device <device>] [--json]   # two finished builds: builds nothing, needs no git repository
  Builds the base commit (a git worktree) and the working tree (head) with the HEAD's contracts, installs them alternately on one device
  (base, head, base, head, ...) and prints one line per metric: REGRESSION / improved / same (proven) / unclear, with p50 and p95 deltas and a 95% interval; hitch is shown as info and never judged.
  Exit code 0 = no regression, 1 = at least one metric regressed, 2 = could not compare (usage, build, device or run failure).
  perfkit-cli compare show [path] [--format text|md|html] re-renders the saved compare.json (default: the latest) without building or running anything; compare also writes index.html (the HTML report) next to compare.json.
  ios|android           the platform to measure (default: the only platform of e2e.config.ts)
  test filters...       only these contracts (file name or title substring, as perfkit-cli build)
  --base <ref>          the commit to compare against: any branch, tag or commit (default: where HEAD left main; perf.config.ts compare.base)
  --base-app <path>     compare these two builds instead: an .apk, a directory of split .apk files, or an iOS .app. Both must come from
  --head-app <path>     perfkit-cli build with this project's contracts (recorded in .perf/build-manifest.json). Not with --base, --rebuild or --cleanup
  --alternations <n|auto>  app launches per side, interleaved (default auto: 3 to 10 pairs, stops once every verdict is decided; a count n >= 3 runs exactly n; compare.alternations)
  --alternations auto   run 3 to 10 pairs and stop as soon as every metric is decided (a regression, an improvement, or proven same); compare.alternations { min, max }, compare.waitFor
  --threshold <pct>     a metric regresses when its p50 is more than this % worse and the change is significant (default 5; compare.threshold)
  --device <device>     the simulator, emulator or phone (name, UDID, adb serial or AVD name; default: the e2e target's device)
  --json                print only the JSON summary on stdout (progress goes to stderr); the summary is also saved next to the reports
  --rebuild             rebuild the base even if a build of the same commit, contracts and perfkit-cli is cached
  --cleanup             remove the base worktree and its cached build afterwards
  --cache-head          also cache the head build as the base build of its commit, so a later compare against that commit doesn't
                        build it. Needs a clean working tree, which the head build then is: e.g. a CI run on the default branch`;

export const PACK_USAGE = `usage: perfkit-cli pack [test filters...] [--base <ref>] [--out <dir>] [--rebuild] [--cleanup] [--cache-head]
       perfkit-cli pack --base-app <path.apk> --head-app <path.apk> [test filters...] [--out <dir>]
       perfkit-cli pack --smoke [test filters...] [--out <dir>]
  Writes what another machine needs to run this project's perf tests on an Android phone, e.g. a device farm: app.apk, tests.zip and pack.json.
  Builds the base commit and the working tree (as perfkit-cli compare does) with no phone connected, or takes two finished builds.
  In the unpacked tests.zip, \`npm ci\` and \`npm start -- --device <serial> --out <dir>\` run the comparison; <dir>/result.json has the outcome.
  The app's source is not in it: only the contracts and what they import, their mock data and the built apps.
  test filters...       only the contract files with a test that matches (file name or title substring); a file is always packed whole
  --base <ref>          the commit to compare against (default: where HEAD left main; perf.config.ts compare.base)
  --base-app <path>     pack these two builds instead. Both must come from perfkit-cli build with this project's contracts
  --head-app <path>
  --smoke               pack the last Android perf build alone: no verdict, it only checks that every metric comes back
  --out <dir>           where to write (default .perf/pack; its contents are replaced)
  --rebuild             rebuild the base even if a build of the same commit, contracts and perfkit-cli is cached
  --cleanup             remove the base worktree and its cached build afterwards
  --cache-head          also cache the head build as the base build of its commit, as perfkit-cli compare --cache-head`;

export type PackArgs = Pick<CompareArgs, 'platform' | 'filters' | 'base' | 'apps' | 'rebuild' | 'cleanup' | 'cacheHead'> & { smoke: boolean; out?: string };

/** Takes `flag` and its value out of `argv`; an error message when the value is missing. */
function takeFlag(argv: string[], flag: string): { value?: string; rest: string[] } | string {
  const i = argv.findIndex((a) => a === flag || a.startsWith(`${flag}=`));
  if (i === -1) return { rest: argv };
  const inline = argv[i].includes('=');
  const value = inline ? argv[i].slice(flag.length + 1) : argv[i + 1];
  if (!value || (!inline && value.startsWith('--'))) return `${flag} needs a value`;
  return { value, rest: [...argv.slice(0, i), ...argv.slice(i + (inline ? 1 : 2))] };
}

/** Parses `perfkit-cli pack` arguments, the builds as `compare` does; returns an error message string on bad input. */
export function parsePackArgs(argv: string[]): PackArgs | string {
  const out = takeFlag(argv, '--out');
  if (typeof out === 'string') return out;
  const notHere = out.rest.find((a) => /^--(alternations|threshold|device|json)(=|$)/.test(a));
  if (notHere) return `unknown option ${notHere}`;
  const smoke = out.rest.includes('--smoke');
  const compare = parseCompareArgs(out.rest.filter((a) => a !== '--smoke'));
  if (typeof compare === 'string') return compare;
  const { platform, filters, base, apps, rebuild, cleanup, cacheHead } = compare;
  if (platform === 'ios') return 'only Android tests can be packed for now';
  if (smoke && (base !== undefined || apps || rebuild || cleanup || cacheHead)) return '--smoke packs the last build alone, it does not go with --base, --base-app, --head-app, --rebuild, --cleanup or --cache-head';
  return { platform: 'android', filters, base, apps, rebuild, cleanup, cacheHead, smoke, out: out.value };
}

export const PACKED_USAGE = `usage: perfkit-cli packed --device <serial> --out <dir>   # in an unpacked test package (perfkit-cli pack): run it on that phone
  Writes <dir>/result.json and the reports. Exit code 0 = no regression, 1 = at least one metric regressed, 2 = no verdict.`;

export type PackedArgs = { device: string; out: string };

/** Parses `perfkit-cli packed` arguments; returns an error message string on bad input. */
export function parsePackedArgs(argv: string[]): PackedArgs | string {
  const device = takeFlag(argv, '--device');
  if (typeof device === 'string') return device;
  const out = takeFlag(device.rest, '--out');
  if (typeof out === 'string') return out;
  if (out.rest.length) return `unknown option ${out.rest[0]}`;
  if (!device.value) return 'pass --device <serial>, the phone to run on';
  if (!out.value) return 'pass --out <dir>, where the result goes';
  return { device: device.value, out: out.value };
}

/** Parses `perfkit-cli compare` arguments; returns an error message string on bad input. */
export function parseCompareArgs(argv: string[]): CompareArgs | string {
  const out: CompareArgs = { filters: [], json: false, rebuild: false, cleanup: false, cacheHead: false };
  let baseApp: string | undefined;
  let headApp: string | undefined;
  const value = (flag: string, i: number): { v: string; next: number } | string => {
    const a = argv[i];
    if (a.includes('=')) return { v: a.slice(a.indexOf('=') + 1), next: i };
    const v = argv[i + 1];
    return v === undefined || v.startsWith('--') ? `${flag} needs a value` : { v, next: i + 1 };
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const flag = a.split('=')[0];
    if (a === '--json') out.json = true;
    else if (a === '--rebuild') out.rebuild = true;
    else if (a === '--cleanup') out.cleanup = true;
    else if (a === '--cache-head') out.cacheHead = true;
    else if (flag === '--base' || flag === '--base-app' || flag === '--head-app' || flag === '--device' || flag === '--alternations' || flag === '--threshold') {
      const r = value(flag, i);
      if (typeof r === 'string') return r;
      i = r.next;
      if (flag === '--base') out.base = r.v;
      else if (flag === '--base-app') baseApp = r.v;
      else if (flag === '--head-app') headApp = r.v;
      else if (flag === '--device') out.device = r.v;
      else if (flag === '--alternations') {
        if (r.v === 'auto') out.alternations = 'auto';
        else if (!/^\d+$/.test(r.v) || Number(r.v) < MIN_ALTERNATIONS) return `--alternations needs an integer >= ${MIN_ALTERNATIONS} (launches per side) or "auto"`;
        else out.alternations = Number(r.v);
      } else {
        const n = Number(r.v);
        if (!Number.isFinite(n) || n <= 0) return '--threshold needs a positive number (percent)';
        out.threshold = n;
      }
    } else if (a.startsWith('--')) return `unknown option ${a}`;
    else if ((a === 'ios' || a === 'android') && !out.platform && !out.filters.length) out.platform = a;
    else out.filters.push(a);
  }
  // --cleanup removes the base cache that --cache-head would add to
  if (out.cacheHead && out.cleanup) return '--cache-head keeps the head build for later compares, and --cleanup removes the cache afterwards: pass one of them';
  if (baseApp === undefined && headApp === undefined) return out;
  if (baseApp === undefined || headApp === undefined) return `${headApp === undefined ? '--base-app needs --head-app' : '--head-app needs --base-app'} too: compare takes both builds or makes both`;
  // an unset variable in a script must not turn into a compare of something else
  if (!baseApp || !headApp) return `${baseApp ? '--head-app' : '--base-app'} needs the path of a build, got an empty value`;
  const gitOnly = out.base !== undefined ? '--base' : out.rebuild ? '--rebuild' : out.cleanup ? '--cleanup' : out.cacheHead ? '--cache-head' : undefined;
  if (gitOnly) return `${gitOnly} is for builds made from git, it does not go with --base-app and --head-app`;
  out.apps = { base: baseApp, head: headApp };
  return out;
}

/**
 * `perfkit-cli run --device <name|UDID|serial|AVD>` (or `--device=<x>`, alias `--udid`): the device the run uses, over `perf.device` and the e2e
 * config's. Lifted out of the arguments so e2e never sees it (it would take the value for a test file). Returns the arguments without it,
 * or an error message when the value is missing.
 */
export function takeDeviceFlag(argv: string[]): { device?: string; args: string[] } | string {
  const args: string[] = [];
  let device: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      args.push(...argv.slice(i));
      break;
    }
    const m = /^--(device|udid)(=(.*))?$/.exec(a);
    if (!m) {
      args.push(a);
      continue;
    }
    const value = m[2] !== undefined ? m[3] : argv[i + 1]?.startsWith('-') ? undefined : argv[i + 1];
    if (!value?.trim()) return `--${m[1]} needs the device to run on: a name, UDID, adb serial or AVD name (e.g. --${m[1]} "iPhone 17 Pro", --${m[1]} emulator-5554)`;
    if (m[2] === undefined) i++;
    device = value.trim();
  }
  return { ...(device ? { device } : {}), args };
}

export type BudgetCaptureArgs = {
  platform?: 'ios' | 'android';
  /** Contract file names or title substrings; none = every contract. */
  filters: string[];
  runs?: number;
  headroom?: number;
  device?: string;
  replaceReference: boolean;
  dryRun: boolean;
};

export const BUDGET_USAGE = `usage: perfkit-cli budget capture [ios|android] [test filters...] [--runs <n>] [--headroom <pct>] [--device <device>] [--replace-reference] [--dry-run]
  Measures the tests on one device and writes what it measured into the contract file as perf.budget(...) calls, together with perf.device(...)
  naming that device as the reference device. Review the git diff, commit it, and from then on \`run\` enforces the budgets on that device.
  Run it on the main branch (a healthy baseline); on a branch use \`perfkit-cli compare\`, which measures the base fresh and needs no budgets.
  ios|android           the platform to measure (default: the only platform of e2e.config.ts)
  test filters...       only these contracts (file name or title substring, as perfkit-cli build); default: every contract
  --runs <n>            app launches to measure (default 5); p50/p95 are pooled over every measured iteration of every launch
  --headroom <pct>      added to the measured p50 and p95 before rounding up (default 20): the budget is the limit, not the baseline
  --device <device>     the simulator, emulator or phone to measure on (name, UDID, adb serial or AVD name; default: the e2e target's device).
                        perf.device is written from this device, you never type it
  --replace-reference   the test already names another reference device for this platform: replace it (default: refuse, write nothing)
  --dry-run             measure, then print the diff and write nothing
  Only this platform's numbers change: the other platform's budgets and reference device are kept (a platform-independent budget
  { p50, p95 } becomes { ios: <new>, android: <old> }). A metric with no data (e.g. hitch without frames) is skipped and listed.`;

/** Parses `perfkit-cli budget capture` arguments (after `budget capture`); returns an error message string on bad input. */
export function parseBudgetCaptureArgs(argv: string[]): BudgetCaptureArgs | string {
  const out: BudgetCaptureArgs = { filters: [], replaceReference: false, dryRun: false };
  const value = (flag: string, i: number): { v: string; next: number } | string => {
    const a = argv[i];
    if (a.includes('=')) return { v: a.slice(a.indexOf('=') + 1), next: i };
    const v = argv[i + 1];
    return v === undefined || v.startsWith('--') ? `${flag} needs a value` : { v, next: i + 1 };
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const flag = a.split('=')[0];
    if (a === '--dry-run') out.dryRun = true;
    else if (a === '--replace-reference') out.replaceReference = true;
    else if (flag === '--runs' || flag === '--headroom' || flag === '--device') {
      const r = value(flag, i);
      if (typeof r === 'string') return r;
      i = r.next;
      if (flag === '--device') out.device = r.v;
      else if (flag === '--runs') {
        if (!/^\d+$/.test(r.v) || Number(r.v) < 1) return '--runs needs an integer >= 1 (app launches to measure)';
        out.runs = Number(r.v);
      } else {
        const n = Number(r.v);
        if (!Number.isFinite(n) || n < 0) return '--headroom needs a number >= 0 (percent added to the measured p50 and p95)';
        out.headroom = n;
      }
    } else if (a.startsWith('--')) return `unknown option ${a}`;
    else if ((a === 'ios' || a === 'android') && !out.platform && !out.filters.length) out.platform = a;
    else out.filters.push(a);
  }
  return out;
}
