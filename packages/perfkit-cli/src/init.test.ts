import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { projectAppIds } from './app-ids.ts';
import { applyInit, EXAMPLE_CONTRACT, installArgv, missingPrerequisites, ownVersion, packageManager, planInit, renderPlan, renderPrerequisites, type InitCommand } from './init.ts';

const dirs: string[] = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const CONFIG = `import { mobile } from "@e2e-dev/mobile";
import type { E2EConfig } from "e2e";

export default {
  targets: [{ name: "ios", engine: mobile({ platform: "ios" }) }],
  tests: ["tests/**/*.e2e.ts"],
} satisfies E2EConfig;
`;

function project(files: Record<string, string> = {}): string {
  const root = mkdtempSync(join(tmpdir(), 'perf-init-'));
  dirs.push(root);
  const all = { 'e2e.config.ts': CONFIG, 'package.json': JSON.stringify({ name: 'app', scripts: { start: 'expo start' }, dependencies: { expo: '57.0.0', 'margelo-analytics-sdk': '*' }, devDependencies: { e2e: '*', 'perfkit-cli': '*' } }, null, 2) + '\n', ...files };
  for (const [f, c] of Object.entries(all)) {
    mkdirSync(join(root, f, '..'), { recursive: true });
    writeFileSync(join(root, f), c);
  }
  return root;
}
const read = (root: string, f: string) => readFileSync(join(root, f), 'utf8');
const run = (root: string) => {
  const plan = planInit(root);
  applyInit(root, plan);
  return plan;
};

test('fresh project: creates, modifies and skips as planned', () => {
  const root = project({ '.gitignore': 'node_modules/\n', 'src/app/_layout.tsx': 'import { Stack } from "expo-router";\nexport default Stack;\n' });
  const plan = run(root);
  assert.deepEqual(plan.actions.map((a) => [a.path, a.kind]), [
    ['e2e.config.ts', 'modify'],
    ['performance/example.perf.ts', 'create'],
    ['src/api/mocking/index.ts', 'create'],
    ['src/app/_layout.tsx', 'modify'],
    ['babel.config.js', 'create'],
    ['package.json', 'modify'],
    ['.gitignore', 'modify'],
    ['.agents/skills/perfkit-cli/SKILL.md', 'create'],
    ['.claude/skills/perfkit-cli', 'create'],
  ]);
  const config = read(root, 'e2e.config.ts');
  assert.match(config, /tests: \["tests\/\*\*\/\*\.e2e\.ts", "performance\/\*\*\/\*\.perf\.ts"\]/);
  assert.match(config, /reporters: \["list", perfReporter\(\)\],/);
  assert.match(config, /import \{ perfReporter \} from "perfkit-cli";/);
  assert.ok(existsSync(join(root, 'performance/example.perf.ts')));
  assert.match(read(root, 'src/api/mocking/index.ts'), /PERF_MOCKING === "1"/);
  assert.match(read(root, 'babel.config.js'), /presets: \['babel-preset-expo'\],\n    plugins: \['perfkit-cli\/babel'\]/);
  assert.equal(read(root, 'src/app/_layout.tsx').split('\n')[0], 'import "../api/mocking";');
  const pkg = JSON.parse(read(root, 'package.json'));
  assert.equal(pkg.scripts['perf:ios'], 'perfkit-cli run --target ios');
  assert.equal(pkg.scripts['perf:android'], undefined, 'the config only has an ios target');
  assert.equal(pkg.scripts.perf, undefined);
  assert.equal(pkg.scripts['perf:mocks'], 'perfkit-cli mocks');
  assert.equal(pkg.scripts['perf:build'], 'perfkit-cli build ios');
  assert.equal(pkg.scripts['perf:build:android'], undefined);
  assert.equal(pkg.scripts.start, 'expo start');
  assert.equal(read(root, '.gitignore'), 'node_modules/\n\n# perfkit-cli (generated)\nperformance/reports/\n.perf/\nperformance/generated/__bundle__.js\nperformance/generated/startup.perf.ts\ne2e.perf-device-*.config.ts\n');
});

test('is idempotent: a second run changes nothing and skips everything', () => {
  const root = project({ 'index.js': "import { AppRegistry } from 'react-native';\nAppRegistry.registerComponent('a', () => null);\n" });
  run(root);
  const FILES = ['e2e.config.ts', 'package.json', '.gitignore', 'performance/example.perf.ts', 'src/api/mocking/index.ts', 'index.js'];
  const snapshot = FILES.map((f) => read(root, f));
  const second = run(root);
  assert.ok(second.actions.every((a) => a.kind === 'skip'), JSON.stringify(second.actions.map((a) => [a.path, a.kind])));
  assert.deepEqual(FILES.map((f) => read(root, f)), snapshot);
  assert.match(read(root, 'index.js'), /^import '\.\/src\/api\/mocking';\nimport \{ AppRegistry \}/);
});

test('never overwrites existing files and reports the skip', () => {
  const root = project({
    'performance/example.perf.ts': '// mine\n',
    'src/api/mocking/index.ts': '// my wiring\n',
  });
  const plan = run(root);
  assert.equal(read(root, 'performance/example.perf.ts'), '// mine\n');
  assert.equal(read(root, 'src/api/mocking/index.ts'), '// my wiring\n');
  const skipped = plan.actions.filter((a) => a.kind === 'skip').map((a) => a.path);
  assert.deepEqual(skipped, ['performance/example.perf.ts', 'src/api/mocking/index.ts', 'index.js']);
  assert.match(renderPlan(plan, false), /= skip +src\/api\/mocking\/index\.ts\n +already exists/);
});

test('keeps existing scripts, even when they differ', () => {
  const root = project({ 'package.json': JSON.stringify({ scripts: { 'perf:mocks': 'custom' }, devDependencies: { 'perfkit-cli': '*' } }, null, 4) + '\n' });
  const plan = run(root);
  const pkg = JSON.parse(read(root, 'package.json'));
  assert.equal(pkg.scripts['perf:mocks'], 'custom');
  assert.equal(pkg.scripts['perf:ios'], 'perfkit-cli run --target ios');
  assert.match(read(root, 'package.json'), /^ {4}"scripts"/m, 'indentation preserved');
  assert.ok(plan.actions.find((a) => a.path === 'package.json')!.lines.some((l) => l.includes('scripts.perf:mocks exists')));
});

test('dry run writes nothing and prints a plan', () => {
  const root = project();
  const plan = planInit(root); // dry run = plan without apply
  const text = renderPlan(plan, true);
  assert.match(text, /\+ create +performance\/example\.perf\.ts/);
  assert.match(text, /~ modify +e2e\.config\.ts/);
  assert.match(text, /dry run: nothing written/);
  assert.equal(read(root, 'e2e.config.ts'), CONFIG);
  assert.ok(!existsSync(join(root, 'performance')));
  assert.ok(!existsSync(join(root, '.gitignore')));
});

test('config: appends to an existing reporters array and keeps single quotes', () => {
  const root = project({
    'e2e.config.ts': `import type { E2EConfig } from 'e2e';\nexport default {\n  tests: ['tests/**/*.e2e.ts'],\n  reporters: ['list'],\n} satisfies E2EConfig;\n`,
  });
  run(root);
  const config = read(root, 'e2e.config.ts');
  assert.match(config, /tests: \['tests\/\*\*\/\*\.e2e\.ts', 'performance\/\*\*\/\*\.perf\.ts'\]/);
  assert.match(config, /reporters: \['list', perfReporter\(\)\]/);
  assert.match(config, /import \{ perfReporter \} from 'perfkit-cli';/);
});

test('config: leaves a config it cannot edit alone and says why', () => {
  const root = project({ 'e2e.config.ts': `export default config;\n` });
  const plan = run(root);
  const a = plan.actions.find((x) => x.path === 'e2e.config.ts')!;
  assert.equal(a.kind, 'skip');
  assert.match(a.lines.join('\n'), /no `tests` key/);
  assert.equal(read(root, 'e2e.config.ts'), `export default config;\n`);
});

test('config: missing e2e.config.ts is reported, not created', () => {
  const root = project();
  rmSync(join(root, 'e2e.config.ts'));
  const plan = run(root);
  assert.equal(plan.actions[0].kind, 'skip');
  assert.ok(!existsSync(join(root, 'e2e.config.ts')));
});

test('.gitignore: adds only the missing perfkit-cli entries, skips when all are ignored, creates when absent', () => {
  const both = project({ '.gitignore': '/performance/reports\n.perf\nperformance/generated/__bundle__.js\nperformance/generated/startup.perf.ts\ne2e.perf-device-*.config.ts\n' });
  assert.equal(run(both).actions.find((a) => a.path === '.gitignore')!.kind, 'skip');
  const reportsOnly = project({ '.gitignore': '# perf reports (generated)\nperformance/reports/\n' });
  assert.equal(run(reportsOnly).actions.find((a) => a.path === '.gitignore')!.kind, 'modify');
  assert.equal(read(reportsOnly, '.gitignore'), '# perf reports (generated)\nperformance/reports/\n\n# perfkit-cli (generated)\n.perf/\nperformance/generated/__bundle__.js\nperformance/generated/startup.perf.ts\ne2e.perf-device-*.config.ts\n');
  const none = project();
  assert.equal(run(none).actions.find((a) => a.path === '.gitignore')!.kind, 'create');
  assert.equal(read(none, '.gitignore'), '# perfkit-cli (generated)\nperformance/reports/\n.perf/\nperformance/generated/__bundle__.js\nperformance/generated/startup.perf.ts\ne2e.perf-device-*.config.ts\n');
});

test('notes: where to import the wiring file, and the missing dependency', () => {
  const root = project({ 'src/app/_layout.tsx': 'export default null;\n' });
  const notes = planInit(root).notes.join('\n');
  assert.doesNotMatch(notes, /import the wiring file/); // done by init itself
  assert.match(notes, /set API_BASE in src\/api\/mocking\/index\.ts/);
  assert.doesNotMatch(notes, /npm i -D/); // init installs the package itself (see the install tests)
});

test('--wiring path is honoured', () => {
  const root = project();
  const plan = planInit(root, { wiring: 'app/perf-mocking.ts' });
  assert.ok(plan.actions.some((a) => a.path === 'app/perf-mocking.ts' && a.kind === 'create'));
});

const BARE = JSON.stringify({ name: 'rn', dependencies: { 'react-native': '0.88.1', 'margelo-analytics-sdk': '*' }, devDependencies: { e2e: '*', 'perfkit-cli': '*' } }, null, 2) + '\n';
const BABEL = `module.exports = {\n  presets: ['module:@react-native/babel-preset'],\n};\n`;
const INDEX = `import { AppRegistry } from 'react-native';\nimport App from './App';\n\nAppRegistry.registerComponent('a', () => App);\n`;
const BARE_E2E = `import type { E2EConfig } from 'e2e';\nimport { mobile } from '@e2e-dev/mobile';\n\nexport default {\n  agents: { default: { system: 'x' } },\n  targets: [{ name: 'ios', engine: mobile({ platform: 'ios' }), app: { bundleId: 'x.y' } }],\n  workers: 1,\n} satisfies E2EConfig;\n`;
const bare = (extra: Record<string, string> = {}) => project({ 'package.json': BARE, 'babel.config.js': BABEL, 'index.js': INDEX, 'e2e.config.ts': BARE_E2E, ...extra });

test('bare project: no perf.config.ts, entry import, babel plugin', () => {
  const root = bare();
  const plan = planInit(root, { apiUrl: 'https://api.acme.dev', platforms: ['ios', 'android'] });
  assert.deepEqual(plan.commands, [], 'nothing to install: the plugin ships with perfkit-cli');
  assert.equal(plan.actions.some((a) => a.path.startsWith('perf.config')), false, 'the build command is worked out by perfkit-cli build');
  applyInit(root, plan);
  assert.equal(existsSync(join(root, 'perf.config.ts')), false);
  assert.match(read(root, 'index.js'), /^import '\.\/src\/api\/mocking';\nimport \{ AppRegistry \}/);
  assert.equal(read(root, 'babel.config.js'), `module.exports = {\n  presets: ['module:@react-native/babel-preset'],\n  plugins: ['perfkit-cli/babel'],\n};\n`);
  assert.match(read(root, 'src/api/mocking/index.ts'), /const API_BASE = "https:\/\/api\.acme\.dev";/);
  assert.match(read(root, 'src/api/mocking/index.ts'), /bundle: require\("\.\.\/\.\.\/\.\.\/performance\/generated\/__bundle__"\)/);
  // the e2e config had no tests/reporters: both inserted, with e2e's default glob kept
  const e2e = read(root, 'e2e.config.ts');
  assert.match(e2e, /^ {2}workers: 1,\n {2}tests: \['tests\/\*\*\/\*\.e2e\.ts', 'performance\/\*\*\/\*\.perf\.ts'\],\n {2}reporters: \['list', perfReporter\(\)\],\n\} satisfies E2EConfig;/m);
  assert.match(e2e, /import \{ mobile \} from '@e2e-dev\/mobile';\nimport \{ perfReporter \} from 'perfkit-cli';/);
});

test('babel.config.js: created for a project without one, Expo and bare', () => {
  const expo = project();
  applyInit(expo, planInit(expo));
  assert.equal(read(expo, 'babel.config.js'), `module.exports = function (api) {\n  api.cache(true);\n  return {\n    presets: ['babel-preset-expo'],\n    plugins: ['perfkit-cli/babel'],\n  };\n};\n`);
  const rn = bare();
  rmSync(join(rn, 'babel.config.js'));
  applyInit(rn, planInit(rn));
  assert.match(read(rn, 'babel.config.js'), /presets: \['module:@react-native\/babel-preset'\],\n  plugins: \['perfkit-cli\/babel'\]/);
});

test('babel.config.js: an Expo function-form config gets the plugin', () => {
  const root = project({ 'babel.config.js': `module.exports = function (api) {\n  api.cache(true);\n  return {\n    presets: ['babel-preset-expo'],\n  };\n};\n` });
  applyInit(root, planInit(root));
  assert.match(read(root, 'babel.config.js'), /presets: \['babel-preset-expo'\],\n    plugins: \['perfkit-cli\/babel'\],/);
});

test('bare project: babel edits handle an existing plugins array', () => {
  const root = bare({ 'babel.config.js': `module.exports = {\n  presets: ['p'],\n  plugins: ['a'],\n};\n` });
  applyInit(root, planInit(root));
  assert.match(read(root, 'babel.config.js'), /plugins: \['perfkit-cli\/babel', 'a'\]/);
});

test('bare project: init is idempotent end to end', () => {
  const root = bare();
  const first = planInit(root);
  applyInit(root, first);
  const files = ['e2e.config.ts', 'index.js', 'babel.config.js', 'src/api/mocking/index.ts', 'package.json'];
  const snap = files.map((f) => read(root, f));
  const second = planInit(root);
  applyInit(root, second);
  assert.equal(second.actions.filter((a) => a.kind !== 'skip').length, 0, JSON.stringify(second.actions.map((a) => [a.path, a.kind])));
  assert.deepEqual(files.map((f) => read(root, f)), snap);
  assert.equal(read(root, 'babel.config.js').match(/perfkit-cli\/babel/g)!.length, 1);
});

test('--no-mocking skips wiring, entry and babel', () => {
  const root = bare();
  const plan = planInit(root, { mocking: false });
  assert.deepEqual(plan.actions.map((a) => a.path), ['e2e.config.ts', 'performance/example.perf.ts', 'package.json', '.gitignore', '.agents/skills/perfkit-cli/SKILL.md', '.claude/skills/perfkit-cli']);
  assert.deepEqual(plan.commands, []);
  assert.ok(plan.notes.some((n) => /mocking not wired/.test(n)));
});

test('device goes into the e2e target\'s mobile({ device }), never into the example contract', () => {
  const root = project({ 'e2e.config.ts': CONFIG.replace('mobile({ platform: "ios" })', 'mobile({ platform: "ios" })') });
  const plan = planInit(root, { platforms: ['ios', 'android'], device: 'iPhone 17 Pro', devices: { android: 'Pixel 9' } });
  const cfg = plan.actions.find((a) => a.path === 'e2e.config.ts')!;
  assert.match(cfg.content!, /mobile\(\{ platform: "ios", device: "iPhone 17 Pro" \}\)/);
  assert.match(cfg.content!, /\{ name: "android", engine: mobile\(\{ platform: "android", device: "Pixel 9" \}\), app: \{ bundleId: "<your android app id>" \} \}/, 'no android target in this config: init adds one');
  assert.ok(cfg.lines.includes('+ ios target: mobile({ device: "iPhone 17 Pro" })'));
  assert.ok(cfg.lines.some((l) => /set the android target's bundleId/.test(l)), 'an unreadable app id is flagged');
  assert.equal(plan.actions.some((a) => a.path.startsWith('perf.config')), false);
  const example = plan.actions.find((a) => a.path === EXAMPLE_CONTRACT)!.content!;
  assert.doesNotMatch(example, /^\s*(device|build)\s*:/m);
  assert.match(example, /^perf\.iterations\(/m);
  assert.match(example, /^perf\('open the list screen', async/m);
});

test('a device the target already has is kept; init stays idempotent with a device', () => {
  const set = CONFIG.replace('mobile({ platform: "ios" })', 'mobile({ platform: "ios", device: "iPhone 16" })');
  const kept = planInit(project({ 'e2e.config.ts': set }), { platforms: ['ios'], device: 'iPhone 17 Pro' });
  assert.doesNotMatch(kept.actions.find((a) => a.path === 'e2e.config.ts')!.content!, /iPhone 17 Pro/);
  const root = project();
  applyInit(root, planInit(root, { platforms: ['ios'], device: 'iPhone 17 Pro' }));
  assert.match(read(root, 'e2e.config.ts'), /device: "iPhone 17 Pro"/);
  const again = planInit(root, { platforms: ['ios'], device: 'iPhone 17 Pro' });
  assert.equal(again.actions.filter((a) => a.kind !== 'skip').length, 0, JSON.stringify(again.actions.map((a) => [a.path, a.kind])));
});

test('--entry picks the file; a missing entry is skipped with a note', () => {
  const root = bare({ 'src/main.js': "import x from './x';\n" });
  const plan = planInit(root, { entry: 'src/main.js' });
  assert.equal(plan.actions.find((a) => a.path === 'src/main.js')!.content!.split('\n')[0], "import './api/mocking';");
  const none = project({ 'package.json': BARE });
  assert.ok(planInit(none).notes.some((n) => /import the wiring file once/.test(n)));
});

test('config: inline object literals and defineConfig() get tests and reporters', () => {
  const root = project({ 'e2e.config.ts': `export default defineConfig({ targets: [] });\n` });
  run(root);
  assert.match(read(root, 'e2e.config.ts'), /defineConfig\(\{ targets: \[\], tests: \["tests\/\*\*\/\*\.e2e\.ts", "performance\/\*\*\/\*\.perf\.ts"\], reporters: \["list", perfReporter\(\)\] \}\)/);
});

test('Expo project: no perf.config.ts is planned', () => {
  const plan = planInit(project());
  assert.equal(plan.actions.some((a) => a.path.startsWith('perf.config')), false);
});

test('renderSummary: one line per changed file; an empty API URL leaves API_BASE empty and says so; no mocking points at the README', async () => {
  const { renderSummary, MANUAL_WIRING } = await import('./init.ts');
  const root = project();
  const plan = planInit(root);
  const text = renderSummary(plan);
  assert.match(text, /^\+ performance\/example\.perf\.ts +example contract/m);
  assert.match(text, /^~ e2e\.config\.ts +added perf tests, reporter/m);
  assert.doesNotMatch(text, /api\.example\.com/);
  assert.match(text, /added scripts perf:mocks, perf:ios, perf:build/);
  assert.match(plan.actions.find((a) => a.path === 'src/api/mocking/index.ts')!.content!, /const API_BASE = "";/);
  assert.ok(plan.notes.some((n) => /set API_BASE/.test(n)));
  assert.ok(planInit(project(), { mocking: false }).notes.includes(MANUAL_WIRING));
});

test('agent skill: copied to .agents/skills/perfkit-cli with a .claude link, refreshed when it differs, skipped with skill: false', async () => {
  const { lstatSync, readlinkSync } = await import('node:fs');
  const { SKILL_DIR } = await import('./init.ts');
  const shipped = readFileSync(join(SKILL_DIR, 'SKILL.md'), 'utf8');
  const root = project();
  applyInit(root, planInit(root));
  assert.equal(read(root, '.agents/skills/perfkit-cli/SKILL.md'), shipped);
  assert.ok(lstatSync(join(root, '.claude/skills/perfkit-cli')).isSymbolicLink());
  assert.equal(readlinkSync(join(root, '.claude/skills/perfkit-cli')), '../../.agents/skills/perfkit-cli');
  assert.equal(read(root, '.claude/skills/perfkit-cli/SKILL.md'), shipped);

  const again = planInit(root);
  assert.deepEqual(again.actions.filter((a) => a.path.includes('skills/')).map((a) => a.kind), ['skip', 'skip']);

  writeFileSync(join(root, '.agents/skills/perfkit-cli/SKILL.md'), 'old version\n');
  const refresh = planInit(root);
  assert.equal(refresh.actions.find((a) => a.path === '.agents/skills/perfkit-cli/SKILL.md')!.kind, 'modify');
  applyInit(root, refresh);
  assert.equal(read(root, '.agents/skills/perfkit-cli/SKILL.md'), shipped);

  const none = planInit(project(), { skill: false });
  assert.ok(!none.actions.some((a) => a.path.includes('skills/')));
});

// ---- prerequisites ----

test('prerequisites: nothing missing in a set-up app', () => {
  assert.deepEqual(missingPrerequisites(project()), []);
});

test('prerequisites: every missing item is listed, each with its fix', () => {
  const root = mkdtempSync(join(tmpdir(), 'perf-init-'));
  dirs.push(root);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'app', dependencies: {} }));
  const missing = missingPrerequisites(root);
  assert.equal(missing.length, 2);
  assert.match(missing[0].problem, /no e2e\.config\.ts.*`e2e` is not in devDependencies/);
  assert.equal(missing[0].fix, 'npx e2e init');
  assert.match(missing[1].problem, /margelo-analytics-sdk/);
  assert.equal(missing[1].fix, 'npm install margelo-analytics-sdk');
  const text = renderPrerequisites(missing);
  assert.match(text, /✖ e2e test runner\n {2}.*\n {2}→ npx e2e init/);
  assert.match(text, /✖ perfkit-sdk\n {2}.*\n {2}→ npm install margelo-analytics-sdk {2}\(then rebuild/);
  assert.doesNotMatch(text, /\x1b\[/);
});

test('prerequisites: e2e only counts in devDependencies, the sdk only in dependencies; the fix follows the lockfile', () => {
  const root = project({ 'package.json': JSON.stringify({ dependencies: { e2e: '*' }, devDependencies: { 'margelo-analytics-sdk': '*' } }), 'yarn.lock': '' });
  const missing = missingPrerequisites(root);
  assert.equal(missing.length, 2);
  assert.equal(missing[0].fix, 'yarn add -D -E e2e');
  assert.equal(missing[1].fix, 'yarn add margelo-analytics-sdk');
});

test('prerequisites: a config with .mts counts', () => {
  const root = project({ 'e2e.config.mts': CONFIG });
  rmSync(join(root, 'e2e.config.ts'));
  assert.deepEqual(missingPrerequisites(root), []);
});

// ---- installing perfkit-cli ----

const noCli = (files: Record<string, string> = {}) => project({ 'package.json': JSON.stringify({ name: 'app', dependencies: { 'margelo-analytics-sdk': '*' }, devDependencies: { e2e: '*' } }, null, 2) + '\n', ...files });

test('install: package manager comes from the lockfile', () => {
  assert.equal(packageManager(noCli()), 'npm');
  assert.equal(packageManager(noCli({ 'yarn.lock': '' })), 'yarn');
  assert.equal(packageManager(noCli({ 'pnpm-lock.yaml': '' })), 'pnpm');
  assert.equal(packageManager(noCli({ 'bun.lockb': '' })), 'bun');
  assert.equal(packageManager(noCli({ 'bun.lock': '' })), 'bun');
  assert.deepEqual(installArgv('npm', 'x@1'), ['npm', 'install', '-D', '-E', 'x@1']);
  assert.deepEqual(installArgv('yarn', 'x@1'), ['yarn', 'add', '-D', '-E', 'x@1']);
  assert.deepEqual(installArgv('pnpm', 'x@1'), ['pnpm', 'add', '-D', '-E', 'x@1']);
  assert.deepEqual(installArgv('bun', 'x@1'), ['bun', 'add', '-d', '--exact', 'x@1']);
});

test('install: planned as a command pinned to the running version, shown by --dry-run, and run before files are written', () => {
  const root = noCli({ 'pnpm-lock.yaml': '' });
  const plan = planInit(root);
  assert.deepEqual(plan.commands.map((c) => c.argv), [['pnpm', 'add', '-D', '-E', `perfkit-cli@${ownVersion()}`]]);
  assert.equal(plan.commands[0].cwd, root);
  assert.match(renderPlan(plan, true), /\$ run +pnpm add -D -E perfkit-cli@/);
  assert.ok(!existsSync(join(root, 'performance')), 'planning (dry run) writes and runs nothing');

  const ran: InitCommand[] = [];
  applyInit(root, plan, (c) => {
    ran.push(c);
    assert.ok(!existsSync(join(root, 'performance')), 'the install runs before any file is written');
    // the package manager rewrites package.json
    const pkg = JSON.parse(read(root, 'package.json'));
    pkg.devDependencies['perfkit-cli'] = ownVersion();
    writeFileSync(join(root, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');
    return { ok: true };
  });
  assert.equal(ran.length, 1);
  const pkg = JSON.parse(read(root, 'package.json'));
  assert.equal(pkg.devDependencies['perfkit-cli'], ownVersion(), "the install's change to package.json survives");
  assert.equal(pkg.scripts['perf:ios'], 'perfkit-cli run --target ios');
});

test('install: skipped when perfkit-cli is already a dependency; a failed install writes nothing', () => {
  assert.deepEqual(planInit(project()).commands, []);
  const root = noCli();
  assert.throws(() => applyInit(root, planInit(root), () => ({ ok: false, error: 'exited with 1' })), /nothing was written/);
  assert.ok(!existsSync(join(root, 'performance')));
});

test('scripts: only the chosen platforms, with the e2e target names', () => {
  const root = project({ 'e2e.config.ts': CONFIG.replace('name: "ios"', 'name: "ios-sim"') });
  applyInit(root, planInit(root, { platforms: ['ios'] }));
  const scripts = JSON.parse(read(root, 'package.json')).scripts;
  assert.equal(scripts['perf:ios'], 'perfkit-cli run --target ios-sim');
  assert.equal(scripts['perf:android'], undefined);
  assert.equal(scripts['perf:build:android'], undefined);
});

// ---- targets and app ids ----

const PBXPROJ = `\t\tbuildSettings = {
\t\t\t\tPRODUCT_BUNDLE_IDENTIFIER = "org.reactjs.native.example.$(PRODUCT_NAME:rfc1034identifier)";
\t\t\t\tPRODUCT_NAME = BareRnDemo;
\t\t\t};
\t\tbuildSettings = {
\t\t\t\tBUNDLE_LOADER = "$(TEST_HOST)";
\t\t\t\tPRODUCT_BUNDLE_IDENTIFIER = "org.reactjs.native.example.$(PRODUCT_NAME:rfc1034identifier)Tests";
\t\t\t};
`;
const E2E_INIT_CONFIG = `import type { E2EConfig } from 'e2e';
import { mobile } from '@e2e-dev/mobile';

export default {
  // Replace Settings with your app's bundle id.
  targets: [{ name: 'ios', engine: mobile({ platform: 'ios' }), app: { bundleId: 'Settings' } }],
  workers: 1,
} satisfies E2EConfig;
`;
const bareApp = (files: Record<string, string> = {}) =>
  project({
    'e2e.config.ts': E2E_INIT_CONFIG,
    'ios/BareRnDemo.xcodeproj/project.pbxproj': PBXPROJ,
    'android/app/build.gradle': 'android {\n    namespace "com.barerndemo"\n    defaultConfig {\n        applicationId "com.barerndemo"\n    }\n}\n',
    ...files,
  });

test('app ids: read from the Xcode app target (test target skipped) and Gradle; Expo app.json without native folders', () => {
  assert.deepEqual(projectAppIds(bareApp()), { ios: 'org.reactjs.native.example.BareRnDemo', android: 'com.barerndemo' });
  const expo = project({ 'app.json': JSON.stringify({ expo: { ios: { bundleIdentifier: 'com.acme.app' }, android: { package: 'com.acme.app' } } }) });
  assert.deepEqual(projectAppIds(expo), { ios: 'com.acme.app', android: 'com.acme.app' });
  assert.deepEqual(projectAppIds(project()), {});
});

test("targets: a chosen platform with no target gets one (device + app id); e2e init's placeholder id becomes the app's", () => {
  const root = bareApp();
  const plan = planInit(root, { platforms: ['ios', 'android'], devices: { ios: "Hur's iPhone", android: 'SM S908E' } });
  applyInit(root, plan);
  const cfg = read(root, 'e2e.config.ts');
  assert.match(cfg, /\{ name: 'ios', engine: mobile\(\{ platform: 'ios', device: 'Hur\\'s iPhone' \}\), app: \{ bundleId: 'org\.reactjs\.native\.example\.BareRnDemo' \} \}/);
  assert.match(cfg, /\{ name: 'android', engine: mobile\(\{ platform: 'android', device: 'SM S908E' \}\), app: \{ bundleId: 'com\.barerndemo' \} \}\]/);
  assert.doesNotMatch(cfg, /Replace Settings/);
  assert.deepEqual(JSON.parse(read(root, 'package.json')).scripts['perf:android'], 'perfkit-cli run --target android');
  const again = planInit(root, { platforms: ['ios', 'android'], devices: { ios: "Hur's iPhone", android: 'SM S908E' } });
  assert.equal(again.actions.find((a) => a.path === 'e2e.config.ts')!.kind, 'skip', 'idempotent');
});

test('targets: a real bundle id is never replaced; platforms init only detected get no new target', () => {
  const own = bareApp({ 'e2e.config.ts': E2E_INIT_CONFIG.replace("'Settings'", "'com.mine.app'") });
  const cfg = planInit(own, { platforms: ['ios'] }).actions.find((a) => a.path === 'e2e.config.ts')!;
  assert.match(cfg.content!, /bundleId: 'com\.mine\.app'/);
  const detected = planInit(bareApp()).actions.find((a) => a.path === 'e2e.config.ts')!;
  assert.doesNotMatch(detected.content!, /platform: 'android'/);
});

test('example contract: runs, cpu/memory budgets and per-platform jank budgets active, the mock line commented, nothing else commented out', () => {
  const example = planInit(project()).actions.find((a) => a.path === EXAMPLE_CONTRACT)!.content!;
  assert.match(example, /^perf\.runs\(1\);/m);
  assert.match(example, /^perf\.iterations\(\{ warmup: 1, measured: 10 \}\);/m);
  assert.match(example, /^perf\.budget\('jank', \{ ios: \{ p50: 2, p95: 10 \}, android: \{ p50: 5, p95: 15 \} \}\);/m);
  assert.doesNotMatch(example, /perf\.platform/);
  assert.match(example, /^perf\.environment\(\{ lowPower: 'off', screen: 'awake', doNotDisturb: true, cooldown: \{\}, otherApps: 'closed' \}\);/m);
  assert.match(example, /\/\/ TODO: wait until the screen has finished loading \(this ends the measured window\)/);
  assert.doesNotMatch(example, /fully displayed/);
  for (const m of ['cpu', 'memory']) assert.match(example, new RegExp(`^perf\\.budget\\('${m}'`, 'm'));
  assert.doesNotMatch(example, /fullDisplay|initialDisplay|hitch|perf\.display/);
  assert.deepEqual(example.match(/^\/\/ perf\.\w+/gm), ['// perf.mock', '// perf.mock']);
  assert.match(example, /mock\.generate\(/);
  assert.match(example, /mock\.describe\(/);
});
