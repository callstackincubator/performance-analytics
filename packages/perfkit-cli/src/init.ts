import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUILD_ENV, isExpoProject, type Platform } from './build.ts';
import { addTargets, e2eConfigName, findMobileCalls, replaceBundleId, setDevice, targetLiteral } from './e2e-config.ts';
import { projectAppIds } from './app-ids.ts';
import { targetsOf } from './device-switch.ts';
import { versionProblems } from './compat.ts';

/**
 * `perfkit-cli init`: wires a project up for perf contracts. Pure planning (`planInit`) is separate from writing (`applyInit`)
 * so `--dry-run` prints exactly what a real run would do. Idempotent, and it never overwrites a file it did not
 * create: existing files are only touched through narrow, additive edits (config entries, missing scripts,
 * one .gitignore line, one import, one Babel plugin), anything it cannot edit safely is skipped and reported.
 * The questions (API URL, mocking, platforms, device) are asked by prompts.ts; `planInit` only takes the answers.
 */

export const TESTS_GLOB = 'performance/**/*.perf.ts';
export const DEFAULT_TESTS_GLOB = 'tests/**/*.e2e.ts';
export const DEFAULT_WIRING = 'src/api/mocking/index.ts';
export const EXAMPLE_CONTRACT = 'performance/example.perf.ts';
/** The perf scripts for `platforms`; `targets` maps a platform to its e2e target name (default: the platform's own name). */
export function scriptsFor(platforms: readonly Platform[] = ['ios', 'android'], targets: Partial<Record<Platform, string>> = {}): Record<string, string> {
  const out: Record<string, string> = { 'perf:mocks': 'perfkit-cli mocks' };
  for (const p of platforms) out[`perf:${p}`] = `perfkit-cli run --target ${targets[p] ?? p}`;
  for (const p of platforms) out[p === 'ios' ? 'perf:build' : `perf:build:${p}`] = `perfkit-cli build ${p}`;
  return out;
}

export type InitOptions = {
  /** Where to write the app wiring file, relative to the root. Default `src/api/mocking/index.ts`. */
  wiring?: string;
  /** API origin the interceptor answers for (the wiring file's `API_BASE`). No default: left empty for the user to fill in. */
  apiUrl?: string;
  /** Wire the interceptor (wiring file, entry import, Babel). Default true. */
  mocking?: boolean;
  /** Platforms to set up. Default: the platforms of the e2e targets, else both. */
  platforms?: Platform[];
  /** Device for every chosen platform that has no entry in `devices`. */
  device?: string;
  /** Device per platform, written into the e2e target's `mobile({ device })` unless that call already has one. */
  devices?: Partial<Record<Platform, string>>;
  /** File that gets the wiring import. Default: detected (`index.js`, Expo's entry or `_layout`). */
  entry?: string;
  /** Install/refresh the agent skill in `.agents/skills/perfkit-cli` (+ `.claude/skills/perfkit-cli` link). Default true. */
  skill?: boolean;
};

export type InitAction = {
  kind: 'create' | 'modify' | 'skip';
  path: string;
  /** Diff-like lines ('+ …') for create/modify, or the reason for a skip. */
  lines: string[];
  /** A few words on what changed, for the short summary a real run prints (`renderSummary`). */
  summary?: string;
  /** Full new content for create/modify. */
  content?: string;
  /** Create `path` as a symlink to this (relative) target instead of writing content. */
  symlink?: string;
  /** Re-derives `content` from the file's current text, used when a command (an install) changed the file after planning. */
  edit?: (current: string) => string;
};

/** `argv` runs in `cwd` (a package install), before any file is written. */
export type InitCommand = { argv: string[]; cwd: string; why: string };
export type InitPlan = { actions: InitAction[]; notes: string[]; commands: InitCommand[] };

const read = (file: string) => readFileSync(file, 'utf8');

export function planInit(root: string, options: InitOptions = {}): InitPlan {
  const actions: InitAction[] = [];
  const notes: string[] = [];
  const commands: InitCommand[] = [];
  const wiring = options.wiring ?? DEFAULT_WIRING;
  const mocking = options.mocking ?? true;
  const expo = isExpoProject(root);
  const platforms = options.platforms ?? detectPlatforms(root);

  const devices: Partial<Record<Platform, string>> = {};
  for (const p of platforms) {
    const d = options.devices?.[p] ?? options.device;
    if (isLiteral(d)) devices[p] = d.trim();
  }
  actions.push(planConfig(root, devices, platforms, options.platforms ?? []));
  actions.push(planExample(root));
  if (mocking) {
    actions.push(planWiring(root, wiring, options.apiUrl));
    const entry = planEntry(root, wiring, options.entry);
    actions.push(entry.action);
    if (entry.note) notes.push(entry.note);
    const babel = planBabel(root, expo);
    actions.push(babel.action);
    if (babel.note) notes.push(babel.note);
  } else {
    notes.push(MANUAL_WIRING);
  }
  actions.push(planScripts(root, platforms));
  actions.push(planGitignore(root));
  if (options.skill ?? true) actions.push(...planSkill(root));

  const wired = actions.find((a) => a.path === wiring);
  if (wired?.kind === 'create' && !options.apiUrl) notes.push(`set API_BASE in ${wiring} to your API origin (left empty, so nothing is mocked yet)`);
  if (!hasDependency(root)) {
    const argv = installArgv(packageManager(root), `perfkit-cli@${ownVersion()}`);
    commands.push({ argv, cwd: root, why: `add perfkit-cli ${ownVersion()} to devDependencies (the perf scripts need its \`perfkit-cli\` binary)` });
  }
  return { actions, notes, commands };
}

// ---- prerequisites ----

export type PackageManager = 'npm' | 'yarn' | 'pnpm' | 'bun';

/** The package manager the project uses, from its lockfile (the root's, else the nearest parent's, for a workspace); npm when none. */
export function packageManager(root: string): PackageManager {
  const locks: [string, PackageManager][] = [['bun.lockb', 'bun'], ['bun.lock', 'bun'], ['pnpm-lock.yaml', 'pnpm'], ['yarn.lock', 'yarn'], ['package-lock.json', 'npm']];
  for (let dir = root; ; dir = dirname(dir)) {
    const hit = locks.find(([f]) => existsSync(join(dir, f)));
    if (hit) return hit[1];
    if (dirname(dir) === dir) return 'npm';
  }
}

/** The command that adds `spec` as an exact devDependency. */
export function installArgv(pm: PackageManager, spec: string): string[] {
  switch (pm) {
    case 'yarn': return ['yarn', 'add', '-D', '-E', spec];
    case 'pnpm': return ['pnpm', 'add', '-D', '-E', spec];
    case 'bun': return ['bun', 'add', '-d', '--exact', spec];
    default: return ['npm', 'install', '-D', '-E', spec];
  }
}

/** Version of the running perfkit-cli (its own package.json, next to `src/` and `dist/` alike). */
export function ownVersion(): string {
  return JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8')).version as string;
}

/**
 * What `init` needs in the app before it writes anything: the e2e runner (config + `e2e` devDependency) and the perfkit-sdk
 * (`margelo-analytics-sdk` dependency). One entry per missing item, each with its fix; empty when all is there. A missing config
 * and a missing `e2e` dependency are one entry, since `npx e2e init` fixes both.
 */
export type Prerequisite = {
  /** What is missing, as a short name. */
  name: string;
  /** Why it counts as missing. */
  problem: string;
  /** The command that fixes it, when there is one. */
  fix?: string;
  /** Plain-text advice after (or instead of) the command. */
  hint?: string;
};

export function missingPrerequisites(root: string): Prerequisite[] {
  const out: Prerequisite[] = [];
  const pm = packageManager(root);
  let pkg: Record<string, any> | undefined;
  try {
    pkg = JSON.parse(read(join(root, 'package.json')));
  } catch {}
  if (!pkg) out.push({ name: 'package.json', problem: `no readable package.json in ${root}`, hint: "run perfkit-cli init from the app's root" });
  const noConfig = !e2eConfigName(root);
  const noE2e = pkg !== undefined && !pkg.devDependencies?.e2e;
  if (noConfig) {
    out.push({ name: 'e2e test runner', problem: `no e2e.config.ts (or e2e.config.mts)${noE2e ? ', and `e2e` is not in devDependencies' : ''}`, fix: 'npx e2e init' });
  } else if (noE2e) {
    out.push({ name: 'e2e test runner', problem: '`e2e` is not in devDependencies', fix: installArgv(pm, 'e2e').join(' ') });
  }
  if (pkg && !pkg.dependencies?.['margelo-analytics-sdk']) {
    const add = installArgv(pm, 'margelo-analytics-sdk').filter((a) => !['-D', '-d', '-E', '--exact'].includes(a));
    out.push({ name: 'perfkit-sdk', problem: '`margelo-analytics-sdk` is not in dependencies', fix: add.join(' '), hint: "then rebuild the app's native code" });
  }
  for (const p of versionProblems(root, pm)) out.push({ name: p.name, problem: p.problem, fix: p.fix, hint: 'the installed e2e packages must fit each other' });
  return out;
}

/** The prerequisites as a note body: a bold name per item, its problem, then the fix command (cyan) and hint (dim) under an arrow. */
export function renderPrerequisites(items: readonly Prerequisite[], color = false): string {
  const c = (code: string, s: string) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
  const code = (s: string) => s.replace(/`([^`]+)`/g, (_, x: string) => c('36', x));
  return items
    .map((p) => {
      const lines = [`${c('31', '✖')} ${c('1', p.name)}`, `  ${code(p.problem)}`];
      if (p.fix) lines.push(`  ${c('2', '→')} ${c('36', p.fix)}${p.hint ? c('2', `  (${p.hint})`) : ''}`);
      else if (p.hint) lines.push(`  ${c('2', `→ ${p.hint}`)}`);
      return lines.join('\n');
    })
    .join('\n\n');
}

export type InitRunner = (cmd: InitCommand) => { ok: boolean; error?: string };
const spawnRunner: InitRunner = (c) => {
  const r = spawnSync(c.argv[0], c.argv.slice(1), { cwd: c.cwd, stdio: 'inherit' });
  return r.error ? { ok: false, error: r.error.message } : { ok: r.status === 0, error: r.status === 0 ? undefined : `exited with ${r.status}` };
};

/** Runs the plan's commands first (a failed install leaves every file untouched), then writes the files. Throws on a failed command. */
export function applyInit(root: string, plan: InitPlan, run: InitRunner = spawnRunner): void {
  for (const c of plan.commands) {
    const r = run(c);
    if (!r.ok) throw new Error(`perfkit-cli init: \`${c.argv.join(' ')}\` failed (${r.error}); nothing was written. Run it yourself, then re-run perfkit-cli init.`);
  }
  for (const a of plan.actions) {
    if (a.kind === 'skip') continue;
    const file = join(root, a.path);
    if (a.symlink !== undefined) {
      mkdirSync(dirname(file), { recursive: true });
      if (!exists(file)) symlinkSync(a.symlink, file);
      continue;
    }
    if (a.content === undefined) continue;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, a.edit && plan.commands.length && existsSync(file) ? a.edit(read(file)) : a.content);
  }
}

/** Shown when mocking is not wired. */
export const MANUAL_WIRING = 'mocking not wired: to add it by hand, follow "perfkit-cli init" in the perfkit-cli README (wiring file, entry import, Babel plugin), or re-run perfkit-cli init --mocking';

/** The short summary a real run prints: one line per changed file, then what is left to do. `renderPlan` has the detail. */
export function renderSummary(plan: InitPlan): string {
  const changed = plan.actions.filter((a) => a.kind !== 'skip');
  const width = Math.max(0, ...changed.map((a) => a.path.length));
  const out = changed.map((a) => `${a.kind === 'create' ? '+' : '~'} ${a.path.padEnd(width)}  ${a.summary ?? ''}`.trimEnd());
  if (!changed.length) out.push('Nothing to change: already set up');
  const problems = plan.actions.filter((a) => a.kind === 'skip' && !/^already|already (configured|ignored|imports|present)|ignores itself/.test(a.lines[0] ?? ''));
  for (const a of problems) out.push(`! ${a.path}: ${a.lines[0]}`);
  return out.join('\n');
}

/** Human-readable plan: `+ create`, `~ modify`, `= skip`, followed by next steps. */
export function renderPlan(plan: InitPlan, dryRun: boolean): string {
  const out: string[] = [];
  for (const a of plan.actions) {
    const tag = a.kind === 'create' ? '+ create' : a.kind === 'modify' ? '~ modify' : '= skip  ';
    out.push(`${tag}  ${a.path}`);
    for (const l of a.lines) out.push(a.kind === 'skip' ? `           ${l}` : `    ${l}`);
  }
  for (const c of plan.commands) out.push(`$ run     ${c.argv.join(' ')}`, `           ${c.why}`);
  const changed = plan.actions.filter((a) => a.kind !== 'skip').length;
  const skipped = plan.actions.length - changed;
  out.push('');
  out.push(dryRun ? `dry run: nothing written (${changed} change(s) planned, ${skipped} skipped)` : `done: ${changed} change(s) written, ${skipped} skipped`);
  if (plan.notes.length) {
    out.push('', 'next:');
    for (const n of plan.notes) out.push(`  - ${n}`);
  }
  return out.join('\n');
}

// ---- e2e.config.ts ----

function configPath(root: string): string | undefined {
  return ['e2e.config.ts', 'e2e.config.mts'].find((n) => existsSync(join(root, n)));
}

/** Platforms of the e2e targets (`mobile({ platform: 'ios' })`), else both. */
export function detectPlatforms(root: string): Platform[] {
  const name = configPath(root);
  const text = name ? read(join(root, name)) : '';
  const found = (['ios', 'android'] as const).filter((p) => new RegExp(`platform\\s*:\\s*["']${p}["']`).test(text));
  return found.length ? found : ['ios', 'android'];
}

/** Index range of the object literal in `export default [defineConfig(] { ... }`, skipping strings and comments. */
function defaultObject(text: string): { open: number; close: number } | undefined {
  const m = /export\s+default\s+(?:[\w.]+\s*\(\s*)?\{/.exec(text);
  if (!m) return undefined;
  const open = m.index + m[0].length - 1;
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (c === '"' || c === "'" || c === '`') {
      for (i++; i < text.length && text[i] !== c; i++) if (text[i] === '\\') i++;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
    } else if (c === '/' && text[i + 1] === '*') {
      i = text.indexOf('*/', i + 2);
      if (i === -1) return undefined;
      i++;
    } else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return { open, close: i };
  }
  return undefined;
}

/** Adds `key: value` properties at the end of the object literal, matching its layout (multi-line or inline). */
function addProps(text: string, props: string[]): string | undefined {
  const obj = defaultObject(text);
  if (!obj) return undefined;
  const inner = text.slice(obj.open + 1, obj.close);
  const head = text.slice(0, obj.close).trimEnd();
  const comma = /[,{]$/.test(head) ? '' : ',';
  if (!inner.includes('\n')) return `${head}${comma} ${props.join(', ')} ${text.slice(obj.close)}`.replace(/\{, /, '{ ');
  const indent = (/\n([ \t]+)\S/.exec(inner) ?? [])[1] ?? '  ';
  const closeIndent = (/\n([ \t]*)$/.exec(text.slice(0, obj.close)) ?? [])[1] ?? '';
  return `${head}${comma}${props.map((p) => `\n${indent}${p},`).join('')}\n${closeIndent}${text.slice(obj.close)}`;
}

/** What `e2e init` writes as the app under test before you replace it (its Settings demo). */
export const E2E_PLACEHOLDER_IDS: Record<Platform, readonly string[]> = { ios: ['Settings', 'com.apple.Preferences'], android: ['com.android.settings'] };

/** `chosen`: the platforms the user picked (prompt or --platforms); only those get a target added when the config has none. */
function planConfig(root: string, devices: Partial<Record<Platform, string>>, platforms: readonly Platform[] = [], chosen: readonly Platform[] = []): InitAction {
  const name = configPath(root);
  if (!name) return { kind: 'skip', path: 'e2e.config.ts', lines: ['no e2e.config.ts found; set up e2e first (npx e2e init), then re-run perfkit-cli init'] };
  const before = read(join(root, name));
  let text = before;
  const lines: string[] = [];
  const quote = (before.match(/\bfrom\s+(["'])/) ?? [])[1] ?? '"';
  const q = (s: string) => `${quote}${s}${quote}`;
  const problems: string[] = [];
  const missing: { key: 'tests' | 'reporters'; prop: string }[] = [];

  // tests: [ ... ]  → add the glob; no `tests` key → add it (keeping e2e's default glob, which a `tests` key replaces)
  const tests = /(\btests\s*:\s*\[)([^\]]*)(\])/.exec(text);
  if (tests) {
    if (!tests[2].includes('performance/**/*.perf.ts')) {
      const body = tests[2].trimEnd();
      const sep = body.trim() === '' ? '' : body.endsWith(',') ? ' ' : ', ';
      text = text.replace(tests[0], `${tests[1]}${body}${sep}${q(TESTS_GLOB)}${tests[3]}`);
      lines.push(`+ tests: add ${q(TESTS_GLOB)}`);
    }
  } else if (/\btests\s*:/.test(text)) problems.push(`\`tests\` is not a literal array; add ${q(TESTS_GLOB)} to it`);
  else missing.push({ key: 'tests', prop: `tests: [${q(DEFAULT_TESTS_GLOB)}, ${q(TESTS_GLOB)}]` });

  // reporters: [ ... ] → add perfReporter(); no `reporters` key → add `["list", perfReporter()]`
  if (!/perfReporter\s*\(/.test(text)) {
    const reporters = /(\breporters\s*:\s*\[)([^\]]*)(\])/.exec(text);
    if (reporters) {
      const body = reporters[2].trimEnd();
      const sep = body.trim() === '' ? '' : body.endsWith(',') ? ' ' : ', ';
      text = text.replace(reporters[0], `${reporters[1]}${body}${sep}perfReporter()${reporters[3]}`);
      lines.push('+ reporters: add perfReporter()');
    } else if (/\breporters\s*:/.test(text)) problems.push('`reporters` is not a literal array; add perfReporter() to it');
    else missing.push({ key: 'reporters', prop: `reporters: [${q('list')}, perfReporter()]` });
  }

  // device: write the chosen device into each target's mobile({ platform, device }) that has none
  for (const [p, d] of Object.entries(devices) as [Platform, string][]) {
    const next = setDevice(text, p, d);
    if (next === undefined) continue;
    text = next;
    lines.push(`+ ${p} target: mobile({ device: ${JSON.stringify(d)} })`);
  }

  // targets: one per chosen platform the config has none for (e2e init writes a single one), with the device and the app's own id
  const ids = projectAppIds(root);
  const absent = chosen.filter((p) => !findMobileCalls(text).some((c) => c.platform === p));
  if (absent.length) {
    const literals = absent.map((p) => targetLiteral(p, devices[p], ids[p] ?? `<your ${p} app id>`, quote));
    const next = addTargets(text, literals);
    if (next === undefined) for (const l of literals) problems.push(`no literal \`targets: [ ... ]\` array; add ${l}`);
    else {
      text = next;
      for (const p of absent) {
        lines.push(`+ ${p} target${devices[p] ? ` on ${JSON.stringify(devices[p])}` : ''}, app ${ids[p] ?? '(id not found)'}`);
        if (!ids[p]) problems.push(`set the ${p} target's bundleId: it could not be read from the project`);
      }
    }
  }
  // app: e2e init's placeholder (its Settings demo) → the app's own bundle id / applicationId
  for (const p of platforms) {
    const id = ids[p];
    const next = id === undefined ? undefined : replaceBundleId(text, p, E2E_PLACEHOLDER_IDS[p], id);
    if (next === undefined) continue;
    text = next.replace(/^[ \t]*\/\/ Replace (Settings|com\.android\.settings) with your app's (bundle id|package name)\.\n/m, '');
    lines.push(`~ ${p} target: bundleId ${id} (was e2e init's placeholder)`);
  }

  if (missing.length) {
    const next = addProps(text, missing.map((m) => m.prop));
    if (next === undefined) for (const m of missing) problems.push(`no \`${m.key}\` key and no \`export default { ... }\` object to add it to; add ${m.prop}`);
    else {
      text = next;
      for (const m of missing) lines.push(`+ ${m.prop}`);
    }
  }

  // import { perfReporter } from "perfkit-cli"
  if (/perfReporter\s*\(/.test(text) && !/import[^;]*\bperfReporter\b[^;]*from/.test(text)) {
    const importLine = `import { perfReporter } from ${q('perfkit-cli')};`;
    const imports = [...text.matchAll(/^import[\s\S]*?;[ \t]*$/gm)];
    const last = imports[imports.length - 1];
    text = last ? text.slice(0, last.index + last[0].length) + `\n${importLine}` + text.slice(last.index + last[0].length) : `${importLine}\n${text}`;
    lines.push(`+ ${importLine}`);
  }

  if (text === before) {
    return { kind: 'skip', path: name, lines: problems.length ? problems : ['already configured'] };
  }
  const what = [lines.some((l) => /tests/.test(l)) && 'perf tests', lines.some((l) => /perfReporter\(\)|reporters/.test(l)) && 'reporter', ...platforms.filter((p) => lines.some((l) => l.startsWith(`+ ${p} target:`))).map((p) => `${p} device`), ...platforms.filter((p) => lines.some((l) => l.startsWith(`+ ${p} target`) && !l.startsWith(`+ ${p} target:`))).map((p) => `${p} target`), lines.some((l) => l.startsWith('~ ')) && 'app ids'].filter(Boolean);
  const action: InitAction = { kind: 'modify', path: name, lines, content: text, summary: `added ${what.join(', ')}` };
  for (const p of problems) action.lines.push(`! ${p}`);
  return action;
}

const isLiteral = (v: string | undefined): v is string => typeof v === 'string' && v.trim() !== '';

// ---- example contract ----

const exampleContract = () => `import { expect } from 'e2e';
import { perf } from 'perfkit-cli'; // add mock here to use mock.generate / mock.describe

/**
 * Example contract. Edit it for one of your screens (the \`perfkit-cli\` agent skill can write these for you), then:
 *   npm run perf:mocks      resolve/generate the mock fixtures (no device needed)
 *   npm run perf:build      Release build with mocking enabled
 *   npm run perf:ios        one run on the ios target (perf:android for android)
 *   npm run perf:ios -- performance/example.perf.ts   (one file; files you pass replace the default glob)
 */

/**
 * Configure the performance test.
 */
perf.iterations({ warmup: 1, measured: 10 }); // per run: discarded warmups, then measured iterations
perf.runs(1); // fresh app launches; with more than 1, budgets gate the cross-run p50/p95
perf.budget('cpu', { p50: 30, p95: 50 }); // % of one core (100 = one full core)
perf.budget('memory', { p50: 250, p95: 300 }); // peak MB
// % of frames that missed their deadline, per platform
perf.budget('jank', { ios: { p50: 2, p95: 10 }, android: { p50: 5, p95: 15 } });
// Steady device for comparable runs: battery saver off, screen awake, Do Not Disturb on, wait for the device to cool, other apps closed
perf.environment({ lowPower: 'off', screen: 'awake', doNotDisturb: true, cooldown: {}, otherApps: 'closed' });

/**
 * Mock the API responses the screen loads.
 */
// perf.mock('GET /items', mock.generate('Item', { items: 500, seed: 1 })); // needs \`type Item = {...}\` under src/
// perf.mock('GET /items', mock.describe('500 items, each with a title and a price', { seed: 1 })); // or describe the data in words

/**
 * The performance test.
 */
perf('open the list screen', async ({ screen, measure }) => {
  // 1. reach the starting point (runs once)
  await expect(screen.getByText('Home')).toBeVisible(); // TODO: a locator that proves the app is at the start

  // 2. only \`run\` repeats; \`reset\` is required and explicit
  await measure('open-list', {
    run: async () => {
      await screen.getByText('Items').tap(); // TODO: the interaction to measure
      await expect(screen.getByText('Loaded')).toBeVisible(); // TODO: wait until the screen has finished loading (this ends the measured window)
    },
    reset: () => screen.getByTestId('BackButton').tap(), // TODO: return to the starting point
    ready: screen.getByText('Home'),
  });
});
`;

function planExample(root: string): InitAction {
  if (existsSync(join(root, EXAMPLE_CONTRACT))) return { kind: 'skip', path: EXAMPLE_CONTRACT, lines: ['already exists'] };
  const dir = join(root, 'performance');
  const existing = existsSync(dir) ? 'performance/ exists' : 'new performance/ directory';
  return { kind: 'create', path: EXAMPLE_CONTRACT, lines: [`+ one example contract (${existing}); edit the TODO locators before running`], content: exampleContract(), summary: 'example contract (edit its TODO locators)' };
}

// ---- app wiring ----

export function wiringContent(apiUrl = '', wiring = DEFAULT_WIRING): string {
  const bundle = posix.relative(posix.dirname(wiring), 'performance/generated/__bundle__');
  return `/**
 * Enabled only in a perf build (\`perfkit-cli build ios|android\` sets ${BUILD_ENV.mocking}=1); a normal build leaves it unset.
 * Every request under an origin is answered from the mock bundle \`perfkit-cli build\` writes (\`perf.mock('GET /items', …)\`, or \`perf.mock('GET auth:/me', …)\` for another alias).
 * Requests no mock serves, including hosts not listed in ORIGINS, are blocked (503) so a perf run never hits the real network.
 */

// A bare React Native tsconfig has no Node types; this keeps \`process.env\` typed without \`@types/node\` (the babel plugin still inlines it).
declare const process: { env: Record<string, string | undefined> };

// Your API origin, the same value your HTTP client uses${apiUrl ? '' : ' (TODO: set it, e.g. "https://api.yourapp.com"; empty mocks nothing)'}.
const API_BASE = ${JSON.stringify(apiUrl)};
// Every host the app talks to, by alias. \`default\` is what a plain 'GET /items' contract route refers to.
const ORIGINS: Record<string, string> = {
  default: API_BASE,
  // auth: "https://auth.yourapp.com",   // → perf.mock('GET auth:/session', …)
};

if (process.env.${BUILD_ENV.mocking} === "1") {
  // require() inside the guard: the perfkit-cli/babel plugin inlines PERF_* at bundle time, so with the flag
  // off this block, the interceptor and the mock bundle are all dropped from the production bundle.
  const { startPerfMocking } = require("perfkit-cli/native") as typeof import("perfkit-cli/native");
  startPerfMocking({
    // Written by \`perfkit-cli build\` (gitignored): one contract per perf test; the launch picks the test's.
    bundle: require(${JSON.stringify(bundle.startsWith('.') ? bundle : `./${bundle}`)}),
    origins: ORIGINS,
  });
}

export {};
`;
}

function planWiring(root: string, path: string, apiUrl?: string): InitAction {
  if (existsSync(join(root, path))) return { kind: 'skip', path, lines: ['already exists (not overwritten); compare it with the startPerfMocking guard in the perf README'] };
  return { kind: 'create', path, lines: [`+ startPerfMocking guard behind ${BUILD_ENV.mocking} (API_BASE = ${JSON.stringify(apiUrl ?? '')})`], content: wiringContent(apiUrl, path), summary: apiUrl ? `mock interceptor for ${apiUrl}` : 'mock interceptor (API_BASE empty: set it)' };
}

// ---- entry file ----

function entryCandidates(root: string): string[] {
  let pkg: Record<string, any> = {};
  try {
    pkg = JSON.parse(read(join(root, 'package.json')));
  } catch {}
  const router = Boolean(pkg.dependencies?.['expo-router'] || String(pkg.main ?? '').includes('expo-router'));
  const layouts = ['src/app/_layout.tsx', 'app/_layout.tsx', 'src/app/_layout.js', 'app/_layout.js'];
  const roots = ['index.js', 'index.ts', 'index.tsx', 'App.tsx', 'App.js', 'App.ts'];
  return router ? [...layouts, ...roots] : [...roots, ...layouts];
}

/** `import "<spec>";` as the first import of the entry, unless it already imports the wiring file. */
function planEntry(root: string, wiring: string, override?: string): { action: InitAction; note?: string } {
  const entry = override ?? entryCandidates(root).find((f) => existsSync(join(root, f)));
  const stem = wiring.replace(/\/index\.[jt]sx?$/, '').replace(/\.[jt]sx?$/, '');
  const rel = posix.relative(posix.dirname(entry ?? 'index.js'), stem) || '.';
  const spec = rel.startsWith('.') ? rel : `./${rel}`;
  if (!entry || !existsSync(join(root, entry))) {
    return {
      action: { kind: 'skip', path: entry ?? 'index.js', lines: [override ? `${override} does not exist` : 'no entry file found (index.js, App.tsx, app/_layout.tsx)'] },
      note: `import the wiring file once, early, in your app entry: import "${spec}";`,
    };
  }
  const before = read(join(root, entry));
  const tail = stem.split('/').slice(-2).join('/').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // matches ./src/api/mocking, @/api/mocking, ../api/mocking (with or without /index)
  if (new RegExp(`(?:import|require)\\b[^;\\n]*["'][^"']*${tail}(?:/index)?["']`).test(before)) return { action: { kind: 'skip', path: entry, lines: ['already imports the wiring file'] } };
  const quote = (before.match(/\bfrom\s+(["'])/) ?? [])[1] ?? '"';
  const line = `import ${quote}${spec}${quote};`;
  const first = /^import\s/m.exec(before);
  const content = first ? before.slice(0, first.index) + line + '\n' + before.slice(first.index) : `${line}\n${before}`;
  return { action: { kind: 'modify', path: entry, lines: [`+ ${line}  (first import: the interceptor must be installed before the app makes requests)`], content, summary: 'imports the interceptor first' } };
}

// ---- babel ----

export const BABEL_PLUGIN = 'perfkit-cli/babel';

const BABEL_FILES = ['babel.config.js', 'babel.config.cjs', '.babelrc.js'];

export const babelConfigTemplate = (expo: boolean): string =>
  expo
    ? `module.exports = function (api) {\n  api.cache(true);\n  return {\n    presets: ['babel-preset-expo'],\n    plugins: ['${BABEL_PLUGIN}'],\n  };\n};\n`
    : `module.exports = {\n  presets: ['module:@react-native/babel-preset'],\n  plugins: ['${BABEL_PLUGIN}'],\n};\n`;

/** Adds `perfkit-cli/babel` to `plugins` (Expo and bare React Native alike); creates babel.config.js when there is none. */
function planBabel(root: string, expo: boolean): { action: InitAction; note?: string } {
  const name = BABEL_FILES.find((n) => existsSync(join(root, n)));
  const manual = `add '${BABEL_PLUGIN}' to plugins in babel.config.js: it inlines ${BUILD_ENV.mocking} at bundle time, so a normal build has no interceptor`;
  if (!name) {
    return { action: { kind: 'create', path: 'babel.config.js', lines: [`+ ${expo ? 'babel-preset-expo' : '@react-native/babel-preset'} preset and plugins: ['${BABEL_PLUGIN}']`], content: babelConfigTemplate(expo), summary: `new, with ${BABEL_PLUGIN}` } };
  }
  const before = read(join(root, name));
  if (before.includes(BABEL_PLUGIN)) return { action: { kind: 'skip', path: name, lines: [`${BABEL_PLUGIN} already configured`] } };

  const entry = `'${BABEL_PLUGIN}'`;
  let content: string | undefined;
  const plugins = /(\bplugins\s*:\s*\[)/.exec(before);
  if (plugins) {
    const idx = plugins.index + plugins[0].length;
    const rest = before.slice(idx);
    const empty = /^\s*\]/.test(rest);
    content = before.slice(0, idx) + entry + (empty ? '' : ', ') + rest;
  } else {
    const presets = /^([ \t]*)presets\s*:\s*\[[^\]]*\],?[ \t]*$/m.exec(before);
    if (presets) {
      const lineEnd = presets.index + presets[0].length;
      const trimmed = presets[0].trimEnd();
      content = before.slice(0, presets.index + trimmed.length) + (trimmed.endsWith(',') ? '' : ',') + `\n${presets[1]}plugins: [${entry}],` + before.slice(lineEnd);
    } else {
      const obj = /(module\.exports\s*=\s*|\breturn\s*)\{/.exec(before);
      if (obj) content = before.slice(0, obj.index + obj[0].length) + `\n  plugins: [${entry}],` + before.slice(obj.index + obj[0].length);
    }
  }
  if (content === undefined) return { action: { kind: 'skip', path: name, lines: ['could not find where to add `plugins`'] }, note: manual };
  return { action: { kind: 'modify', path: name, lines: [`+ plugins: [${entry}]`], content, summary: `added ${BABEL_PLUGIN}` } };
}

// ---- package.json ----

function hasDependency(root: string): boolean {
  try {
    const pkg = JSON.parse(read(join(root, 'package.json')));
    return Boolean(pkg.dependencies?.['perfkit-cli'] || pkg.devDependencies?.['perfkit-cli']);
  } catch {
    return false;
  }
}

function addScripts(raw: string, wanted: Record<string, string>): { content: string; lines: string[]; skipped: string[] } | undefined {
  let pkg: Record<string, any>;
  try {
    pkg = JSON.parse(raw);
  } catch {
    return undefined;
  }
  const scripts: Record<string, string> = { ...(pkg.scripts ?? {}) };
  const lines: string[] = [];
  const skipped: string[] = [];
  for (const [name, cmd] of Object.entries(wanted)) {
    if (name in scripts) {
      if (scripts[name] !== cmd) skipped.push(`scripts.${name} exists ("${scripts[name]}"), kept`);
      continue;
    }
    scripts[name] = cmd;
    lines.push(`+ scripts.${name}: "${cmd}"`);
  }
  pkg.scripts = scripts;
  const indent = (raw.match(/^([ \t]+)"/m) ?? [])[1] ?? '  ';
  return { content: JSON.stringify(pkg, null, indent) + (raw.endsWith('\n') ? '\n' : ''), lines, skipped };
}

function planScripts(root: string, platforms: readonly Platform[]): InitAction {
  const path = 'package.json';
  const file = join(root, path);
  if (!existsSync(file)) return { kind: 'skip', path, lines: ['no package.json found'] };
  const config = configPath(root);
  const text = config ? read(join(root, config)) : '';
  const targets: Partial<Record<Platform, string>> = {};
  for (const p of platforms) {
    const [name] = targetsOf(text, p);
    if (name) targets[p] = name;
  }
  const SCRIPTS = scriptsFor(platforms, targets);
  const r = addScripts(read(file), SCRIPTS);
  if (!r) return { kind: 'skip', path, lines: ['package.json is not valid JSON; add the scripts by hand: ' + JSON.stringify(SCRIPTS)] };
  if (!r.lines.length) return { kind: 'skip', path, lines: r.skipped.length ? r.skipped : ['perf scripts already present'] };
  return { kind: 'modify', path, lines: [...r.lines, ...r.skipped.map((s) => `= ${s}`)], content: r.content, edit: (current) => addScripts(current, SCRIPTS)?.content ?? current, summary: `added scripts ${r.lines.map((l) => /scripts\.(.+?): "/.exec(l)?.[1]).join(', ')}` };
}

// ---- agent skill ----

/** The skill shipped in the package (`skills/perfkit-cli`), next to `src/` and `dist/` alike. */
export const SKILL_DIR = fileURLToPath(new URL('../skills/perfkit-cli/', import.meta.url));
export const SKILL_PATH = '.agents/skills/perfkit-cli';
const SKILL_LINK = '.claude/skills/perfkit-cli';

/** True for a file, a directory or a symlink (even a dangling one). */
function exists(file: string): boolean {
  try {
    lstatSync(file);
    return true;
  } catch {
    return false;
  }
}

function skillFiles(dir: string, base = ''): string[] {
  return readdirSync(join(dir, base), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? skillFiles(dir, posix.join(base, e.name)) : [posix.join(base, e.name)]));
}

/**
 * Copies the shipped skill to `.agents/skills/perfkit-cli/` and links `.claude/skills/perfkit-cli` to it (the layout
 * `npx skills add` produces), like `e2e init`. These files are perfkit-cli's own: a re-run after an upgrade refreshes them.
 */
function planSkill(root: string): InitAction[] {
  let files: string[];
  try {
    files = skillFiles(SKILL_DIR);
  } catch {
    return [{ kind: 'skip', path: SKILL_PATH, lines: ['the skill is missing from the installed package'] }];
  }
  const actions: InitAction[] = files.map((f): InitAction => {
    const path = posix.join(SKILL_PATH, f);
    const content = read(join(SKILL_DIR, f));
    const target = join(root, path);
    if (!existsSync(target)) return { kind: 'create', path, lines: ['+ perfkit-cli agent skill'], content, summary: 'agent skill for coding agents' };
    if (read(target) === content) return { kind: 'skip', path, lines: ['already up to date'] };
    return { kind: 'modify', path, lines: ['~ refreshed from the installed perfkit-cli'], content, summary: 'agent skill, refreshed' };
  });
  actions.push(exists(join(root, SKILL_LINK))
    ? { kind: 'skip', path: SKILL_LINK, lines: ['already exists'] }
    : { kind: 'create', path: SKILL_LINK, lines: [`+ symlink to ../../${SKILL_PATH} (Claude Code)`], symlink: `../../${SKILL_PATH}`, summary: `link to ${SKILL_PATH} (Claude Code)` });
  return actions;
}

// ---- .gitignore ----

// What perfkit-cli writes that never belongs in git: run reports, the build manifest (local state of the last perf build), and the mock bundle (derived from the committed fixtures on every build).
const IGNORES = [
  { line: 'performance/reports/', covers: ['performance/reports', 'performance/reports/', '/performance/reports', '/performance/reports/', 'performance/', '/performance/'], selfIgnore: 'performance/reports/.gitignore' },
  { line: '.perf/', covers: ['.perf', '.perf/', '/.perf', '/.perf/'], selfIgnore: '.perf/.gitignore' },
  { line: 'performance/generated/__bundle__.js', covers: ['performance/generated/__bundle__.js', '/performance/generated/__bundle__.js', 'performance/generated/__bundle__*', '__bundle__.js', '**/__bundle__.js'], selfIgnore: 'performance/generated/.gitignore' },
  { line: 'performance/generated/startup.perf.ts', covers: ['performance/generated/startup.perf.ts', '/performance/generated/startup.perf.ts', 'startup.perf.ts'], selfIgnore: 'performance/generated/.gitignore' },
  // perf.device's per-device copy of e2e.config.ts, removed after each run; ignored in case a run is killed outright
  { line: 'e2e.perf-device-*.config.ts', covers: ['e2e.perf-device-*.config.ts', '/e2e.perf-device-*.config.ts'] },
] as { line: string; covers: string[]; selfIgnore?: string }[];

function planGitignore(root: string): InitAction {
  const path = '.gitignore';
  const file = join(root, path);
  const before = existsSync(file) ? read(file) : '';
  const lines = new Set(before.split('\n').map((l) => l.trim()));
  const missing = IGNORES.filter((i) => !i.covers.some((c) => lines.has(c)) && !(i.selfIgnore && existsSync(join(root, i.selfIgnore)))).map((i) => i.line);
  if (missing.length === 0) return { kind: 'skip', path, lines: [`${IGNORES.map((i) => i.line).join(' and ')} already ignored`] };
  const content = `${before}${before && !before.endsWith('\n') ? '\n' : ''}${before ? '\n' : ''}# perfkit-cli (generated)\n${missing.join('\n')}\n`;
  return { kind: existsSync(file) ? 'modify' : 'create', path, lines: missing.map((l) => `+ ${l}`), content, summary: `ignores ${missing.join(' and ')}` };
}
