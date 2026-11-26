import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { e2eFilesGiven, parseInitArgs } from './args.ts';
import type { ListedDevice } from './device.ts';
import { resolveInitOptions, type Prompter } from './prompts.ts';

const dirs: string[] = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const project = (pkg: object) => {
  const root = mkdtempSync(join(tmpdir(), 'perf-prompts-'));
  dirs.push(root);
  writeFileSync(join(root, 'package.json'), JSON.stringify(pkg));
  writeFileSync(join(root, 'e2e.config.ts'), 'export default {};\n');
  return root;
};
const BARE = { dependencies: { 'react-native': '0.88.1' } };
const parse = (...a: string[]) => parseInitArgs(a) as Exclude<ReturnType<typeof parseInitArgs>, string>;

const IOS: ListedDevice = { platform: 'ios', value: 'iPhone 17 Pro', label: 'iPhone 17 Pro', hint: 'booted', kind: 'simulator', booted: true };
const OFF: ListedDevice = { platform: 'ios', value: 'iPhone 16', label: 'iPhone 16', hint: 'shut down', kind: 'simulator', booted: false };
const PIXEL: ListedDevice = { platform: 'android', value: 'emulator-5554', label: 'Pixel 10 Pro (emulator-5554)', hint: 'booted', kind: 'emulator', booted: true };
const NONE = async () => [] as ListedDevice[];
const has = (...d: ListedDevice[]) => async () => d;

test('parseInitArgs: flags, = form, repeated platforms, errors', () => {
  const a = parse('--yes', '--dry-run', '--api-url=https://x.dev/v1', '--no-mocking', '--platforms', 'ios,android', '--device', 'iPhone 17 Pro', '--entry', 'index.js');
  assert.deepEqual([a.yes, a.dryRun, a.apiUrl, a.mocking, a.platforms, a.device, a.entry], [true, true, 'https://x.dev/v1', false, ['ios', 'android'], 'iPhone 17 Pro', 'index.js']);
  assert.equal(parse().mocking, undefined);
  assert.match(parseInitArgs(['--api-url', 'nope']) as string, /must look like/);
  assert.match(parseInitArgs(['--platforms', 'web']) as string, /ios, android/);
  assert.match(parseInitArgs(['--device']) as string, /needs a value/);
  assert.match(parseInitArgs(['--wat']) as string, /unexpected argument --wat/);
  assert.match(parseInitArgs(['--ios-build', 'x']) as string, /--ios-build is gone/);
});

test('e2eFilesGiven: positionals that are not a flag value', () => {
  assert.equal(e2eFilesGiven([]), false);
  assert.equal(e2eFilesGiven(['--target', 'ios']), false);
  assert.equal(e2eFilesGiven(['--target=ios', '--no-cache', '--trace']), false);
  assert.equal(e2eFilesGiven(['--trace', 'on', '--video', 'retain-on-failure']), false);
  assert.equal(e2eFilesGiven(['--target', 'ios', 'performance/users-clients.perf.ts']), true);
  assert.equal(e2eFilesGiven(['users-clients', '--target', 'ios']), true);
  assert.equal(e2eFilesGiven(['--trace', 'a.perf.ts']), true);
  assert.equal(e2eFilesGiven(['--', 'a.perf.ts']), true);
});

test('non-interactive: nothing is asked; the first booted device per platform is the default', async () => {
  const none = (await resolveInitOptions(parse('--yes'), project(BARE), false, undefined, NONE)) as any;
  assert.deepEqual([none.mocking, none.apiUrl, none.devices, none.platforms], [true, undefined, {}, undefined]);
  const ios = (await resolveInitOptions(parse('--yes'), project(BARE), false, undefined, has(IOS, PIXEL))) as any;
  assert.deepEqual(ios.devices, { ios: 'iPhone 17 Pro', android: 'emulator-5554' });
  const flagged = (await resolveInitOptions(parse('--yes', '--ios-device', 'iPhone 16'), project(BARE), false, undefined, has(IOS))) as any;
  assert.equal(flagged.devices.ios, 'iPhone 16');
  const off = (await resolveInitOptions(parse('--yes'), project(BARE), false, undefined, has(OFF))) as any;
  assert.equal(off.devices.ios, undefined, 'a shut-down simulator is never picked unattended');
});

test('a device already set in e2e.config.ts is not asked for and not overwritten', async () => {
  const root = project(BARE);
  writeFileSync(join(root, 'e2e.config.ts'), 'export default { targets: [{ engine: mobile({ platform: "ios", device: "iPhone 16" }) }] };\n');
  const o = (await resolveInitOptions(parse('--yes', '--device', 'X'), root, false, undefined, has(IOS))) as any;
  assert.equal(o.devices.ios, undefined);
});

function script(answers: unknown[]): { prompter: Prompter; asked: string[]; options: unknown[][] } {
  const asked: string[] = [];
  const options: unknown[][] = [];
  const next = (m: string, o?: unknown[]) => (asked.push(m), o && options.push(o), answers.shift());
  const prompter: Prompter = {
    text: async (m, _placeholder, validate) => {
      for (;;) {
        const v = (next(m) ?? '') as string;
        const err = validate?.(v);
        if (!err) return v;
      }
    },
    confirm: async (m) => next(m) as boolean | undefined,
    multiselect: async (m, o) => next(m, o) as never,
    select: async (m, o) => next(m, o) as never,
    info: () => {},
    task: (_m, work) => work(),
  };
  return { prompter, asked, options };
}

test('interactive: select, multiselect, confirm and text in order; flags skip their step; the device list is the select', async () => {
  const { prompter, asked, options } = script(['bad', 'https://api.acme.dev', true, true, ['ios', 'android'], 'iPhone 17 Pro', '']);
  const o = (await resolveInitOptions(parse(), project(BARE), true, prompter, has(IOS, PIXEL))) as any;
  assert.equal(o.apiUrl, 'https://api.acme.dev');
  assert.deepEqual(o.platforms, ['ios', 'android']);
  assert.deepEqual(o.devices, { ios: 'iPhone 17 Pro' }); // '' = None for android
  assert.equal(asked.length, 7);
  assert.equal(o.skill, true);
  assert.deepEqual((options[1] as any[]).map((x) => x.label), ['Let e2e pick', 'iPhone 17 Pro']);
  const empty = script(['', true, false, ['ios'], '']);
  const e = (await resolveInitOptions(parse(), project(BARE), true, empty.prompter, has(IOS, OFF))) as any;
  assert.equal(e.apiUrl, undefined, 'an empty URL is not defaulted');
  assert.equal(e.skill, false);
  assert.deepEqual((empty.options[1] as any[]).map((x) => x.label), ['Let e2e pick', 'iPhone 17 Pro', 'iPhone 16']);
  const flagged = script([]);
  await resolveInitOptions(parse('--api-url', 'https://a.dev', '--mocking', '--no-skill', '--platforms', 'ios', '--device', 'd'), project(BARE), true, flagged.prompter, has(IOS));
  assert.deepEqual(flagged.asked, []);
});

test('interactive: cancelling any step returns null', async () => {
  assert.equal(await resolveInitOptions(parse(), project(BARE), true, { ...script([]).prompter, text: async () => undefined }, NONE), null);
  const { prompter } = script(['https://api.acme.dev', true, true, ['ios'], undefined]);
  assert.equal(await resolveInitOptions(parse(), project(BARE), true, prompter, has(IOS)), null);
});
