import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parseEnvArgs } from './args.ts';
import { buildRows, matrixCell, OPTION_ORDER, type DeviceKind, type OptionId } from './doctor.ts';
import { syncEnvironmentSource, syncReadme } from './environment-docs.ts';
import { buildOutcomes, CAPABILITIES, capabilityOf, defaultInstall, isProblem, legacyOutcome, outcomeFor, planEnvironment, renderPlan, targetKindOf, TARGET_KINDS, unsupportedProblems, type CapId, type EnvAction, type EnvTargetKind } from './environment-capabilities.ts';
import { renderEnvPlans } from './env-plan.ts';
import type { EnvironmentConfig } from './environment.ts';

/** The expected action for every option x value x target, written out so a change to the table is a visible, deliberate edit. */
const EXPECTED: Record<CapId, [EnvAction, EnvAction, EnvAction, EnvAction]> = {
  //                     android device, android emulator, iPhone, iOS simulator
  'network:online': ['set', 'set', 'check', 'unsupported'],
  'network:offline': ['set', 'set', 'checklist', 'unsupported'],
  'network:airplane': ['set', 'set', 'checklist', 'unsupported'],
  lowPower: ['set', 'set', 'check', 'unsupported'],
  screen: ['set', 'set', 'set', 'unsupported'],
  'doNotDisturb:on': ['set', 'set', 'checklist', 'unsupported'],
  'doNotDisturb:off': ['set', 'set', 'checklist', 'unsupported'],
  cooldown: ['set', 'set', 'set', 'unsupported'],
  otherApps: ['set', 'set', 'set', 'unsupported'],
  'install:keep': ['set', 'set', 'set', 'set'],
  'install:clear-data': ['set', 'set', 'set', 'unsupported'],
  'install:fresh': ['set', 'set', 'set', 'unsupported'],
};
const CONFIG_OF: Record<CapId, EnvironmentConfig> = {
  'network:online': { network: 'online' },
  'network:offline': { network: 'offline' },
  'network:airplane': { network: 'airplane' },
  lowPower: { lowPower: 'off' },
  screen: { screen: 'awake' },
  'doNotDisturb:on': { doNotDisturb: true },
  'doNotDisturb:off': { doNotDisturb: false },
  cooldown: { cooldown: {} },
  otherApps: { otherApps: 'closed' },
  'install:keep': { install: 'keep' },
  'install:clear-data': { install: 'clear-data' },
  'install:fresh': { install: 'fresh' },
};

test('the table: every option x value x target cell is as specified (12 rows x 4 kinds)', () => {
  assert.deepEqual(Object.keys(CAPABILITIES).sort(), Object.keys(EXPECTED).sort());
  for (const id of Object.keys(EXPECTED) as CapId[]) TARGET_KINDS.forEach((k, i) => assert.equal(CAPABILITIES[id][k].action, EXPECTED[id][i], `${id} on ${k}`));
});

test('planEnvironment: every declared option produces exactly one line with the table action, on every kind', () => {
  for (const id of Object.keys(EXPECTED) as CapId[]) {
    TARGET_KINDS.forEach((k, i) => {
      const plan = planEnvironment(CONFIG_OF[id], k).filter((l) => !l.implicit);
      assert.equal(plan.length, 1, `${id} on ${k}`);
      assert.equal(plan[0].capability, id);
      assert.equal(plan[0].action, EXPECTED[id][i], `${id} on ${k}`);
      assert.ok(plan[0].how.length > 10, `${id} on ${k} says how`);
    });
  }
});

test('planEnvironment: install default is shown where it is applied (Android clear-data, iPhone keep) and never as a simulator warning', () => {
  assert.deepEqual(planEnvironment({ network: 'online' }, 'android-device').map((l) => [l.option, l.value, !!l.implicit]), [['network', 'online', false], ['install', 'clear-data (default)', true]]);
  assert.equal(planEnvironment({ lowPower: 'off' }, 'ios-device').find((l) => l.option === 'install')?.capability, 'install:keep');
  assert.deepEqual(planEnvironment({ lowPower: 'off' }, 'ios-simulator').map((l) => l.option), ['lowPower']);
  assert.equal(defaultInstall('android-emulator'), 'clear-data');
  assert.deepEqual(planEnvironment({ enforce: 'fail', apk: 'a.apk', app: 'x.app' }, 'ios-simulator'), []); // parameters are not state
});

test('renderPlan: option, value, action and how, one line each', () => {
  const text = renderPlan(planEnvironment({ lowPower: 'off', network: 'airplane', cooldown: { timeoutMs: 60000 } }, 'ios-device'), 'ios-device');
  const lines = text.split('\n');
  assert.equal(lines[0], 'perfkit-cli environment plan (iPhone):');
  assert.match(lines[1], /^ {2}network\s+airplane\s+checklist\s+\(turn Airplane Mode on/);
  assert.match(lines[2], /^ {2}lowPower\s+off\s+check\s+\(read from the app; turn it off in Settings > Battery/);
  assert.match(lines[3], /^ {2}cooldown\s+≤60s\s+set\s+\(the app's thermal state/);
  assert.match(renderPlan([], 'ios-simulator'), /nothing declared/);
});

test('unsupported options become enforce problems naming the target', () => {
  const plan = planEnvironment({ screen: 'awake', lowPower: 'off' }, 'ios-simulator');
  assert.deepEqual(unsupportedProblems(plan, 'ios-simulator').map((p) => p.split(' (')[0]), ['lowPower off: unsupported on iOS simulator', 'screen awake: unsupported on iOS simulator']);
  assert.deepEqual(unsupportedProblems(planEnvironment({ screen: 'awake', lowPower: 'off', cooldown: {} }, 'android-device'), 'android-device'), []);
});

test('targetKindOf and capabilityOf', () => {
  assert.equal(targetKindOf({ platform: 'android', kind: 'emulator' }), 'android-emulator');
  assert.equal(targetKindOf({ platform: 'android', kind: 'device' }), 'android-device');
  assert.equal(targetKindOf({ platform: 'ios', kind: 'simulator' }), 'ios-simulator');
  assert.equal(targetKindOf({ platform: 'ios', kind: 'device' }), 'ios-device');
  assert.equal(targetKindOf({ platform: 'web' }), undefined);
  assert.equal(targetKindOf(undefined), undefined);
  assert.equal(capabilityOf('network', 'wifi'), undefined);
  assert.equal(capabilityOf('doNotDisturb', false), 'doNotDisturb:off');
});

test('outcomeFor: the six report names plus set failed and skipped', () => {
  assert.equal(outcomeFor('set', 'applied'), 'set');
  assert.equal(outcomeFor('set', 'already-set'), 'already set');
  assert.equal(outcomeFor('set', 'failed'), 'set failed');
  assert.equal(outcomeFor('check', 'already-set'), 'checked ok');
  assert.equal(outcomeFor('check', 'applied'), 'checked ok');
  assert.equal(outcomeFor('check', 'failed'), 'checked failed');
  assert.equal(outcomeFor('set', 'skipped'), 'skipped');
  assert.equal(outcomeFor('check', 'skipped'), 'skipped');
  assert.equal(outcomeFor('checklist', 'applied'), 'checklist');
  assert.equal(outcomeFor('unsupported', 'failed'), 'unsupported');
  assert.equal(legacyOutcome('applied'), 'set');
  assert.equal(legacyOutcome('already-set'), 'already set');
  assert.equal(legacyOutcome('failed'), 'failed');
  for (const o of ['checked failed', 'set failed', 'skipped', 'unsupported', 'failed']) assert.ok(isProblem(o), o);
  for (const o of ['set', 'already set', 'checked ok', 'checklist']) assert.ok(!isProblem(o), o);
});

test('buildOutcomes: iPhone mixes set, check, checklist; a missing result is skipped, never silent', () => {
  const cfg: EnvironmentConfig = { screen: 'awake', lowPower: 'off', network: 'online', doNotDisturb: true, cooldown: {}, otherApps: 'closed' };
  const plan = planEnvironment(cfg, 'ios-device');
  const o = buildOutcomes(plan, [
    { option: 'screen', status: 'applied', before: 'auto-lock', after: 'idle timer disabled' },
    { option: 'lowPower', status: 'failed', before: 'on', error: 'Low Power Mode is on' },
    { option: 'network', status: 'already-set', before: 'wifi', after: 'wifi' },
  ], { timeoutMs: 120000, outcome: 'cooled', startState: 'fair', endState: 'nominal', waitedMs: 41000 });
  const by = Object.fromEntries(o.map((x) => [x.option, x.outcome]));
  assert.deepEqual(by, { network: 'checked ok', lowPower: 'checked failed', screen: 'set', doNotDisturb: 'checklist', cooldown: 'set', otherApps: 'skipped', install: 'already set' }); // install keep (the iPhone default) runs no devicectl step
  assert.equal(o.find((x) => x.option === 'lowPower')?.error, 'Low Power Mode is on');
  assert.equal(o.length, plan.length);
});

test('buildOutcomes: cooldown outcomes and Android emulator / simulator', () => {
  const plan = planEnvironment({ cooldown: {} }, 'android-emulator');
  const rec = (outcome: 'nominal-at-start' | 'cooled' | 'timed-out' | 'unreadable') => buildOutcomes(plan, [], { timeoutMs: 1000, outcome, startState: 'a', endState: 'b', waitedMs: 1000 })[0].outcome;
  assert.deepEqual((['nominal-at-start', 'cooled', 'timed-out', 'unreadable'] as const).map(rec), ['already set', 'set', 'set failed', 'set failed']);
  assert.equal(buildOutcomes(plan, [])[0].outcome, 'skipped');
  const sim = buildOutcomes(planEnvironment({ network: 'online', cooldown: {}, install: 'keep' }, 'ios-simulator'), []);
  assert.deepEqual(sim.map((x) => [x.option, x.outcome]), [['network', 'unsupported'], ['cooldown', 'unsupported'], ['install', 'already set']]); // keep: no step runs, it holds
});

test('every kind: every option is accounted for (no silent drop) across all 4 kinds', () => {
  const all: EnvironmentConfig = { network: 'offline', lowPower: 'off', screen: 'awake', doNotDisturb: false, cooldown: {}, otherApps: 'closed', install: 'fresh' };
  for (const k of TARGET_KINDS as readonly EnvTargetKind[]) assert.deepEqual(planEnvironment(all, k).map((l) => l.option), ['network', 'lowPower', 'screen', 'doNotDisturb', 'cooldown', 'otherApps', 'install'], k);
});

test('doctor matrix is derived from the table: the same action gives the same status, per kind', () => {
  const kinds: [DeviceKind, EnvTargetKind][] = [['android', 'android-device'], ['ios-simulator', 'ios-simulator'], ['ios-device', 'ios-device']];
  const cap: Partial<Record<OptionId, CapId>> = { network: 'network:online', airplane: 'network:airplane', lowPower: 'lowPower', screenAwake: 'screen', doNotDisturb: 'doNotDisturb:on', otherApps: 'otherApps', install: 'install:clear-data', cooldown: 'cooldown' };
  for (const [dk, tk] of kinds) {
    for (const [opt, id] of Object.entries(cap) as [OptionId, CapId][]) {
      const cell = CAPABILITIES[id][tk];
      const want = cell.action === 'unsupported' ? 'not-applicable' : cell.action === 'checklist' ? 'checklist' : cell.action === 'check' ? 'checked' : cell.via === 'app' ? 'in-app' : 'controlled';
      assert.equal(matrixCell(dk, opt).status, want, `${opt} on ${dk}`);
      assert.match(matrixCell(dk, opt).note ?? '', new RegExp(cell.how.slice(0, 12).replace(/[()]/g, '.')), `${opt} note on ${dk}`);
    }
  }
  assert.ok(OPTION_ORDER.every((o) => buildRows('ios-simulator', {}).some((r) => r.option === o)));
});

test('docs: the README table and the TSDoc lines are generated from the table (run node scripts/sync-env-docs.ts)', () => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  assert.equal(syncReadme(readme), readme, 'README capability table is out of date: run node scripts/sync-env-docs.ts');
  const src = readFileSync(new URL('./environment.ts', import.meta.url), 'utf8');
  assert.equal(syncEnvironmentSource(src), src, 'EnvironmentConfig TSDoc is out of date: run node scripts/sync-env-docs.ts');
});

test('parseEnvArgs: env plan needs a file and --platform; target defaults to device and must fit the platform', () => {
  assert.deepEqual(parseEnvArgs(['plan', 'a.perf.ts', '--platform', 'ios']), { action: 'plan', file: 'a.perf.ts', platform: 'ios', target: 'device' });
  assert.deepEqual(parseEnvArgs(['plan', '--platform=android', '--target', 'emulator', 'a.perf.ts']), { action: 'plan', file: 'a.perf.ts', platform: 'android', target: 'emulator' });
  assert.deepEqual(parseEnvArgs(['plan', 'a.perf.ts', '--platform', 'ios', '--target', 'simulator']), { action: 'plan', file: 'a.perf.ts', platform: 'ios', target: 'simulator' });
  assert.match(String(parseEnvArgs(['plan', '--platform', 'ios'])), /needs a contract file/);
  assert.match(String(parseEnvArgs(['plan', 'a.perf.ts'])), /--platform ios\|android is required/);
  assert.match(String(parseEnvArgs(['plan', 'a.perf.ts', '--platform', 'ios', '--target', 'emulator'])), /--target for ios must be device or simulator/);
  assert.match(String(parseEnvArgs(['plan', 'a.perf.ts', '--platform', 'android', '--target', 'simulator'])), /--target for android must be device or emulator/);
  assert.match(String(parseEnvArgs(['plan', 'a', 'b', '--platform', 'ios'])), /unexpected argument b/);
  assert.match(String(parseEnvArgs(['nope'])), /expected plan, apply or restore/);
});

test('env plan: renders each test, folds identical plans, notes layering', () => {
  const text = renderEnvPlans([{ title: 'a', environment: { lowPower: 'off' } }, { title: 'b', environment: { lowPower: 'off' } }, { title: 'c', environment: undefined }], 'ios-device');
  assert.match(text, /# a\n# b\nperfkit-cli environment plan \(iPhone\):\n {2}lowPower/);
  assert.match(text, /# c\n.*no perf\.environment\(\) declared/);
  assert.match(text, /perfReporter/);
  assert.match(renderEnvPlans([{ title: 'a', environment: { screen: 'awake' } }], 'ios-simulator'), /screen\s+awake\s+unsupported/);
  assert.match(renderEnvPlans([], 'ios-device'), /no perf\(\) tests/);
});

test('env plan: loads a contract file in registration-only mode and resolves per-platform values', async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { pathToFileURL } = await import('node:url');
  const { loadPlannedTests, envPlanFromFile } = await import('./env-plan.ts');
  const dir = mkdtempSync(join(tmpdir(), 'env-plan-'));
  try {
    const file = join(dir, 'a.perf.ts');
    writeFileSync(file, `import { perf } from '${pathToFileURL(new URL('./perf.ts', import.meta.url).pathname).href}';\nperf.environment({ lowPower: 'off', install: { ios: 'keep', android: 'fresh' } });\nperf('t', async () => {});\n`);
    const ios = await loadPlannedTests(file, 'ios');
    assert.deepEqual(ios, [{ title: 't', environment: { lowPower: 'off', install: 'keep' } }]);
    assert.equal((await loadPlannedTests(file, 'android'))[0].environment?.install, 'fresh');
    assert.match(await envPlanFromFile(file, 'ios', 'simulator'), /lowPower\s+off\s+unsupported/);
    await assert.rejects(loadPlannedTests(join(dir, 'missing.perf.ts'), 'ios'), /no such file/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
