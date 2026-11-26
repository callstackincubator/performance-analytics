import * as clack from '@clack/prompts';
import { INIT_USAGE, validateApiUrl, type InitArgs } from './args.ts';
import type { Platform } from './build.ts';
import { listDevices, type ListedDevice } from './device.ts';
import { readConfiguredDevices } from './e2e-config.ts';
import { detectPlatforms, type InitOptions } from './init.ts';

export { INIT_USAGE };

/**
 * The questions `perfkit-cli init` asks. Every method resolves `undefined` when the user cancels (Ctrl+C / Esc), so the flow
 * can stop without writing anything. Injectable: tests script it, the CLI passes `clackPrompter()`.
 */
export interface Prompter {
  /** `placeholder` is a dimmed hint, never a value: Enter on an empty field answers ''. */
  text(message: string, placeholder: string, validate?: (value: string) => string | undefined): Promise<string | undefined>;
  confirm(message: string, initial: boolean): Promise<boolean | undefined>;
  multiselect<T extends string>(message: string, options: { value: T; label: string }[], initial: T[]): Promise<T[] | undefined>;
  select<T extends string>(message: string, options: { value: T; label: string; hint?: string }[], initial?: T): Promise<T | undefined>;
  info(message: string): void;
  /** Runs `work` behind a spinner (e2e-style), stopping it with `done(result)`. */
  task<T>(message: string, work: () => Promise<T>, done: (result: T) => string): Promise<T>;
}

const answer = (v: unknown): any => (clack.isCancel(v) ? undefined : v);

/** The e2e-style stepper: `@clack/prompts` select, multiselect, confirm and text. */
export function clackPrompter(): Prompter {
  return {
    text: async (message, placeholder, validate) => {
      const v = await clack.text({ message, placeholder, validate: validate && ((v) => validate(v ?? '')) });
      return clack.isCancel(v) ? undefined : (v ?? '');
    },
    confirm: async (message, initialValue) => answer(await clack.confirm({ message, initialValue })),
    multiselect: async (message, options, initial) => answer(await clack.multiselect({ message, options: options as never, initialValues: initial, required: true })),
    select: async (message, options, initial) => answer(await clack.select({ message, options: options as never, initialValue: initial, maxItems: 8 })),
    info: (m) => clack.log.info(m),
    task: async (message, work, done) => {
      const s = clack.spinner();
      s.start(message);
      try {
        const r = await work();
        s.stop(done(r));
        return r;
      } catch (e) {
        s.error(message);
        throw e;
      }
    },
  };
}

/** Value of the "leave it to e2e" choice in the device step. */
const NO_DEVICE = '';

/**
 * Turns flags into planInit options. A flag answers its step. Without `interactive` (`--yes`, no TTY, agents) every other
 * step takes its default: mocking on, the e2e targets' platforms, and the first booted device per platform (none: e2e picks). Returns an
 * error message, or `null` when the user cancelled.
 */
export async function resolveInitOptions(
  args: InitArgs,
  root: string,
  interactive: boolean,
  prompts?: Prompter,
  devices: () => Promise<ListedDevice[]> = () => listDevices(root),
): Promise<InitOptions | string | null> {
  const o: InitOptions = { wiring: args.wiring, apiUrl: args.apiUrl, mocking: args.mocking, platforms: args.platforms, device: args.device, devices: { ...args.devices }, entry: args.entry, skill: args.skill };
  const q = interactive ? prompts : undefined;

  if (q && o.apiUrl === undefined) {
    // No default: an empty answer leaves API_BASE for the user to fill in (init's summary says so).
    const v = await q.text('API base URL the app calls (requests under it are mocked)', 'e.g. https://api.yourapp.com, or leave empty to set it later', (x) => (x.trim() ? validateApiUrl(x) : undefined));
    if (v === undefined) return null;
    o.apiUrl = v.trim() || undefined;
  }
  if (q && o.mocking === undefined) {
    const v = await q.confirm('Wire the mocking interceptor into the app?', true);
    if (v === undefined) return null;
    o.mocking = v;
  }
  o.mocking ??= true;

  if (q && o.skill === undefined) {
    const v = await q.confirm('Install the perfkit-cli agent skill (.agents/skills/perfkit-cli) for coding agents?', true);
    if (v === undefined) return null;
    o.skill = v;
  }
  o.skill ??= true;

  if (q && !args.platforms) {
    const v = await q.multiselect<Platform>('Platforms to set up', [{ value: 'ios', label: 'iOS' }, { value: 'android', label: 'Android' }], detectPlatforms(root));
    if (v === undefined) return null;
    o.platforms = v;
  }

  // The device is the e2e target's own `mobile({ device })`: ask only for targets that have none yet.
  const set = readConfiguredDevices(root);
  let found: ListedDevice[] | undefined;
  for (const p of o.platforms ?? detectPlatforms(root)) {
    const flagged = (args.devices[p] ?? args.device)?.trim();
    if (set[p]) {
      (q ?? { info() {} }).info(`${p}: e2e.config.ts already sets device '${set[p]}'`);
      delete o.devices![p];
      continue;
    }
    if (flagged) {
      o.devices![p] = flagged;
      continue;
    }
    found ??= q ? await q.task('Looking for devices', devices, (r) => `Found ${r.length} device${r.length === 1 ? '' : 's'}`) : await devices();
    const list = found.filter((d) => d.platform === p);
    const booted = list.find((d) => d.booted);
    if (!list.length) {
      q?.info(`${p}: no simulator, emulator or connected device found; e2e will pick one (or pass --${p}-device)`);
      continue;
    }
    if (!q) {
      // unattended: only a device that is already up, never one that would need booting
      if (booted) o.devices![p] = booted.value;
      continue;
    }
    const v = await q.select(
      `${p === 'ios' ? 'iOS' : 'Android'} device to test on (written to the e2e target)`,
      [{ value: NO_DEVICE, label: 'Let e2e pick', hint: 'a booted device, else it boots one' }, ...list.map((d) => ({ value: d.value, label: d.label, hint: d.hint }))],
      booted?.value ?? NO_DEVICE,
    );
    if (v === undefined) return null;
    if (v !== NO_DEVICE) o.devices![p] = v;
  }
  delete o.device;
  return o;
}
