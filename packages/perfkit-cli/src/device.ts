import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { readConfiguredDevices } from './e2e-config.ts';

/**
 * Matching rule: EXACT, case-insensitive, whitespace-collapsed equality of the whole device name.
 * `iPhone 17` does NOT match `iPhone 17 Pro` / `iPhone 17e` (prefix matching would silently accept a different
 * screen size and chip). A contract that wants "any iPhone 17 variant" must say so by naming the exact device.
 */
export function deviceMatches(expected: string, actual: string): boolean {
  // `_` counts as a space: a shut-down emulator is listed by its AVD name (Pixel_10_Pro), a booted one as Pixel 10 Pro
  const norm = (s: string) => s.trim().replace(/[\s_]+/g, ' ').toLowerCase();
  return norm(expected) === norm(actual);
}

export type DeviceSource = 'test' | 'config';

/** Which device a test must run on: the test's own `perf.device()` beats the e2e target's `mobile({ device })`; undefined when neither names one. */
export function resolveExpectedDevice(testDevice: string | undefined, configDevice: string | undefined): { name: string; source: DeviceSource } | undefined {
  const test = testDevice?.trim();
  if (test) return { name: test, source: 'test' };
  const config = configDevice?.trim();
  return config ? { name: config, source: 'config' } : undefined;
}

export function deviceMismatchMessage(expected: string, actual: string, source: DeviceSource = 'config'): string {
  const by = source === 'test'
    ? `this test declares device '${expected}' (perf.device)`
    : `the e2e target declares device '${expected}' (mobile({ device }) in e2e.config.ts)`;
  const fix = source === 'test'
    ? "Run through `perfkit-cli run`, which starts the test on that device, or point the e2e target at it, or change perf.device."
    : 'Boot that device, or change device in e2e.config.ts.';
  return `perf device mismatch: ${by} but runs on '${actual}'. Match is exact ('iPhone 17' != 'iPhone 17 Pro'). ${fix}`;
}

type SessionInfo = { name?: string; device?: string | { name?: string; udid?: string; id?: string }; deviceName?: string; id?: string; device_udid?: string; platform?: string };

/** Device names and ids of the e2e-owned sessions in `agent-device session list --json` output (`e2e-<target>-<slot>`). */
export function parseSessionDeviceNames(json: string): string[] {
  const sessions = (JSON.parse(json).data?.sessions ?? []) as SessionInfo[];
  return sessions
    .filter((s) => (s.name ?? '').startsWith('e2e-'))
    // the name, plus the serial/udid: mobile({ device }) accepts either.
    // agent-device 0.21 reports `device` as the name string with `id`/`device_udid` beside it; older shapes nest an object.
    .flatMap((s) => {
      const d = typeof s.device === 'object' && s.device ? s.device : undefined;
      return [typeof s.device === 'string' ? s.device : (d?.name ?? s.deviceName ?? ''), s.id ?? d?.id ?? '', s.device_udid ?? d?.udid ?? ''];
    })
    .filter(Boolean);
}

export function sessionDeviceNames(cwd?: string): string[] {
  try {
    return parseSessionDeviceNames(execFileSync('npx', ['agent-device', 'session', 'list', '--json'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
  } catch {
    return [];
  }
}

/** Names of booted iOS simulators (fallback when no session reports one). */
export function bootedSimulatorNames(): string[] {
  try {
    const out = execFileSync('xcrun', ['simctl', 'list', 'devices', 'booted', '--json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const devices = JSON.parse(out).devices as Record<string, { name: string; state: string }[]>;
    return Object.values(devices).flat().filter((d) => d.state === 'Booted').map((d) => d.name);
  } catch {
    return [];
  }
}

/** Model name and serial of each device in `adb devices -l` output (fallback for Android when no session reports one). */
export function parseAdbNames(text: string): string[] {
  return text
    .split('\n')
    .slice(1)
    .map((l) => l.trim().split(/\s+/))
    .filter((p) => p[1] === 'device')
    .flatMap((p) => [p.find((x) => x.startsWith('model:'))?.slice(6).replace(/_/g, ' ') ?? '', p[0]])
    .filter(Boolean);
}

export function connectedAndroidNames(): string[] {
  try {
    return parseAdbNames(execFileSync('adb', ['devices', '-l'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
  } catch {
    return [];
  }
}

/**
 * Checks the device the e2e target runs on against the test's `perf.device()`, else the target's own `device` in e2e.config.ts (`mobile({ device })`).
 * Nothing to check (returns undefined) when neither names one. Throws on mismatch; returns the matching name otherwise.
 */
export function enforceDevice(root: string, platform: 'ios' | 'android' | undefined, testDevice?: string): string | undefined {
  const expected = resolveExpectedDevice(testDevice, platform ? readConfiguredDevices(root)[platform] : undefined);
  if (!expected) return undefined;
  let names = sessionDeviceNames(root);
  if (!names.length) names = platform === 'android' ? connectedAndroidNames() : bootedSimulatorNames();
  return checkDevice(expected.name, names, expected.source);
}

/** The pure part of `enforceDevice`: `names` are the detected device names. Returns the matching one, throws otherwise. */
export function checkDevice(expected: string, names: string[], source: DeviceSource = 'config'): string {
  if (!names.length) throw new Error(`perf device check: ${source === 'test' ? 'this test declares' : 'the e2e target declares'} '${expected}' but the actual device could not be determined (no e2e agent-device session, no booted simulator)`);
  const actual = names.find((n) => deviceMatches(expected, n)) ?? names[0];
  if (!deviceMatches(expected, actual)) throw new Error(deviceMismatchMessage(expected, [...new Set(names)].join(', '), source));
  return actual;
}

export type ListedDevice = {
  platform: 'ios' | 'android';
  /** The value for `mobile({ device })`. */
  value: string;
  /** What the user sees. */
  label: string;
  /** Shown next to the focused option: booted, shut down, connected. */
  hint?: string;
  kind: 'simulator' | 'emulator' | 'device';
  /** The device's own name when `value` is something else (a booted emulator's value is its serial). */
  name?: string;
  /** The id agent-device lists it under (simulator UDID, adb serial), when known. */
  id?: string;
  /** Up now (a booted simulator/emulator or a connected phone). */
  booted: boolean;
};

type AgentDevice = { platform?: string; id?: string; name?: string; kind?: string; booted?: boolean };

const run = promisify(execFile);
const out = async (cmd: string, args: string[], cwd?: string, timeout = 10000) => (await run(cmd, args, { cwd, encoding: 'utf8', timeout })).stdout;

const hintFor = (kind: ListedDevice['kind'], booted: boolean) =>
  kind === 'device' ? 'connected device' : booted ? 'booted' : 'shut down: e2e boots it when the run starts';

/**
 * Devices e2e can drive: simulators/emulators, booted or not (e2e boots a named one before timing starts), and
 * connected phones. One entry per name (a booted one wins), sorted booted first, then phones, then shut-down ones.
 * From agent-device, else simctl + adb (that fallback cannot see a physical iPhone). Async so a spinner can animate.
 * `all`: every device unranked, so simulators that share a name (one per iOS runtime) each keep their UDID, for an exact lookup.
 */
export async function listDevices(cwd?: string, all = false): Promise<ListedDevice[]> {
  let found: ListedDevice[] = [];
  try {
    const devices = (JSON.parse(await out('npx', ['--no-install', 'agent-device', 'devices', '--json'], cwd, 30000)).data?.devices ?? []) as AgentDevice[];
    found = devices
      .filter((d) => (d.platform === 'ios' || d.platform === 'android') && d.name)
      .map((d): ListedDevice => {
        const kind = d.kind === 'emulator' || d.kind === 'device' ? d.kind : 'simulator';
        const booted = kind === 'device' || d.booted === true;
        // an emulator's name can repeat across AVDs; its serial is the exact handle e2e accepts
        const value = d.platform === 'android' && kind === 'emulator' && booted && d.id ? d.id : d.name!;
        return { platform: d.platform as 'ios' | 'android', value, label: value !== d.name ? `${d.name} (${value})` : d.name!, hint: hintFor(kind, booted), kind, booted, ...(d.id ? { id: d.id } : {}), ...(value !== d.name ? { name: d.name! } : {}) };
      });
  } catch {
    /* fall through to simctl + adb */
  }
  if (!found.length) found = [...(await simctlDevices()), ...(await adbDevices())];
  return all ? found : rank(found);
}

/** One entry per platform + value (a booted one wins); booted first, then phones, then shut down; stable otherwise. */
export function rank(list: ListedDevice[]): ListedDevice[] {
  const seen = new Map<string, ListedDevice>();
  for (const d of list) {
    const key = `${d.platform}:${d.value}`;
    const prev = seen.get(key);
    if (!prev || (d.booted && !prev.booted)) seen.set(key, d);
  }
  const order = (d: ListedDevice) => (d.kind !== 'device' && d.booted ? 0 : d.kind === 'device' ? 1 : 2);
  return [...seen.values()].map((d, i) => ({ d, i })).sort((a, b) => order(a.d) - order(b.d) || a.i - b.i).map((x) => x.d);
}

async function simctlDevices(): Promise<ListedDevice[]> {
  try {
    const groups = JSON.parse(await out('xcrun', ['simctl', 'list', 'devices', 'available', '-j'])).devices as Record<string, { name: string; state: string; udid?: string }[]>;
    // newest runtime first, so a name shared across runtimes keeps the latest one
    return Object.keys(groups)
      .filter((k) => k.includes('iOS'))
      .sort()
      .reverse()
      .flatMap((k) => groups[k])
      .map((d) => {
        const booted = d.state === 'Booted';
        return { platform: 'ios', value: d.name, label: d.name, hint: hintFor('simulator', booted), kind: 'simulator', booted, ...(d.udid ? { id: d.udid } : {}) };
      });
  } catch {
    return [];
  }
}

async function adbDevices(): Promise<ListedDevice[]> {
  try {
    return (await out('adb', ['devices', '-l']))
      .split('\n')
      .slice(1)
      .map((l) => l.trim().split(/\s+/))
      .filter((p) => p[1] === 'device')
      .map((p) => {
        const model = p.find((x) => x.startsWith('model:'))?.slice(6).replace(/_/g, ' ');
        const kind = p[0].startsWith('emulator-') ? ('emulator' as const) : ('device' as const);
        return { platform: 'android' as const, value: p[0], label: `${model ?? p[0]} (${p[0]})`, hint: hintFor(kind, true), kind, booted: true };
      });
  } catch {
    return [];
  }
}
