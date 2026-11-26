import { execFileSync } from 'node:child_process';
import { discoverDevices, type DoctorDevice } from './doctor-probe.ts';
import { readConfiguredDevices } from './e2e-config.ts';
import { deviceMatches } from './device.ts';

export type TargetDevice = { platform: 'ios' | 'android'; kind: 'simulator' | 'emulator' | 'device'; id?: string; sessionDevice?: unknown };

type Exec = typeof execFileSync;

type SessionInfo = {
  name?: string;
  platform?: string;
  /** agent-device 0.21 reports the device name here (a string) with `id`/`device_udid`/`kind` beside it; older shapes nest an object. */
  device?: string | { name?: string; platform?: string; id?: string; udid?: string; serial?: string; kind?: string; target?: string };
  id?: string;
  device_udid?: string;
  kind?: string;
};

/** A simulator's UDID is a plain UUID (8-4-4-4-12); a physical iPhone's is `00008150-000A5C3421B8C01C` (8-16 hex). */
export const isSimulatorUdid = (id: string): boolean => /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/i.test(id);

/** Target device of the live e2e agent-device session(s). Tolerant of agent-device's field names. */
export function targetFromSessions(sessions: SessionInfo[]): TargetDevice | undefined {
  const s = sessions.find((x) => (x.name ?? '').startsWith('e2e-'));
  if (!s) return undefined;
  const d = typeof s.device === 'object' && s.device ? s.device : {};
  const platformRaw = String(d.platform ?? s.platform ?? '').toLowerCase();
  const platform: 'ios' | 'android' = platformRaw.startsWith('android') || (s.name ?? '').includes('android') ? 'android' : 'ios';
  const id = d.id ?? d.serial ?? d.udid ?? s.id ?? s.device_udid;
  const kindRaw = String(d.kind ?? d.target ?? s.kind ?? '').toLowerCase();
  let kind: TargetDevice['kind'];
  if (kindRaw.includes('emulator')) kind = 'emulator';
  else if (kindRaw.includes('simulator')) kind = 'simulator';
  else if (kindRaw === 'device' || kindRaw.includes('physical')) kind = 'device';
  else if (platform === 'android') kind = 'emulator';
  else kind = id && !isSimulatorUdid(id) ? 'device' : 'simulator'; // no kind reported: tell a phone from a simulator by its UDID shape
  return { platform, kind, id, sessionDevice: s.device ?? d };
}

export function readTargetDevice(cwd?: string, exec: Exec = execFileSync): TargetDevice | undefined {
  try {
    const out = exec('npx', ['agent-device', 'session', 'list', '--json'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }) as unknown as string;
    return targetFromSessions((JSON.parse(out).data?.sessions ?? []) as SessionInfo[]);
  } catch {
    return undefined;
  }
}

/** Serial of the adb device whose model matches `name` ("SM S908E" ↔ `model:SM_S908E`), when exactly one does. */
export function adbSerialForName(name: unknown, exec: Exec = execFileSync): string | undefined {
  const want = typeof name === 'object' && name ? (name as { name?: unknown }).name : name;
  if (typeof want !== 'string') return undefined;
  try {
    const out = exec('adb', ['devices', '-l'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }) as unknown as string;
    const hits = out.split('\n').slice(1).map((l) => l.trim().split(/\s+/)).filter((p) => p[1] === 'device' && p.find((x) => x.startsWith('model:'))?.slice(6).replace(/_/g, ' ') === want);
    return hits.length === 1 ? hits[0][0] : undefined;
  } catch {
    return undefined;
  }
}

/** Serials of `device`-state entries in `adb devices` (fallback when the session does not report one). */
export function adbSerials(exec: Exec = execFileSync): string[] {
  try {
    const out = exec('adb', ['devices'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }) as unknown as string;
    return out.split('\n').slice(1).map((l) => l.trim().split(/\s+/)).filter((p) => p[1] === 'device').map((p) => p[0]);
  } catch {
    return [];
  }
}

/**
 * CPU ABI of the Android device a Gradle install will target: ANDROID_SERIAL, else the only connected device.
 * undefined with no device, several devices and no ANDROID_SERIAL, or an unreadable/odd answer (the build then keeps all ABIs).
 */
export function androidTargetAbi(env: NodeJS.ProcessEnv = process.env, exec: Exec = execFileSync, serials: string[] = adbSerials(exec)): string | undefined {
  const serial = env.ANDROID_SERIAL || (serials.length === 1 ? serials[0] : undefined);
  if (!serial) return undefined;
  try {
    const abi = (exec('adb', ['-s', serial, 'shell', 'getprop', 'ro.product.cpu.abi'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }) as unknown as string).trim();
    return /^[a-z0-9_-]+$/i.test(abi) ? abi : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The target when no e2e agent-device session is listed: the e2e runner closes its session after a failed test, so the next test's
 * setup finds none and would run without a device (no cpu/memory/fps, no perf.environment). The device the e2e target configures
 * (`mobile({ device })`, a name or an id) is matched against what is connected instead. undefined when it is not connected or not named.
 */
export async function targetFromConfig(root: string, platform: string, discover: () => Promise<DoctorDevice[]> = discoverDevices, configured = readConfiguredDevices(root), testDevice?: string, avdName: (serial: string) => string | undefined = emulatorAvdName): Promise<TargetDevice | undefined> {
  const plat = platform === 'android' ? 'android' : platform === 'ios' ? 'ios' : undefined;
  const want = plat && (testDevice?.trim() || configured[plat])?.toLowerCase(); // perf.device() beats mobile({ device })
  if (!plat || !want) return undefined;
  const devices = (await discover()).filter((d) => (plat === 'android' ? d.kind === 'android' : d.kind !== 'android'));
  // adb names an emulator by its model; an AVD name (what e2e boots a shut-down emulator by) is asked of each running emulator
  const hit =
    devices.find((d) => d.id.toLowerCase() === want || deviceMatches(want, d.name)) ??
    (plat === 'android' ? devices.find((d) => d.id.startsWith('emulator-') && deviceMatches(want, avdName(d.id) ?? '')) : undefined);
  if (!hit) return undefined;
  const kind: TargetDevice['kind'] = hit.kind === 'ios-device' ? 'device' : hit.kind === 'ios-simulator' ? 'simulator' : hit.id.startsWith('emulator-') ? 'emulator' : 'device';
  return { platform: plat, kind, id: hit.id, sessionDevice: hit.name };
}

/** The AVD name of a running emulator (`adb -s emulator-5554 emu avd name` → Pixel_10_Pro), undefined when adb cannot tell. */
export function emulatorAvdName(serial: string, exec: Exec = execFileSync): string | undefined {
  try {
    const out = exec('adb', ['-s', serial, 'emu', 'avd', 'name'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }) as unknown as string;
    const name = out.split('\n').map((l) => l.trim()).find((l) => l && l !== 'OK');
    return name || undefined;
  } catch {
    return undefined;
  }
}
