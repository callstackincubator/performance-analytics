/**
 * The thin shell layer of `perfkit-cli doctor`: finds devices and runs the read-only device commands.
 * Everything here goes through a `Runner`, so tests and callers can swap it. Nothing in this file changes a device setting.
 */
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { androidProfile, buildRows, iosDeviceProfile, simulatorProfile, type DeviceKind, type DoctorReport, type Probe, type Probes } from './doctor.ts';

/** Runs a command and resolves with stdout; rejects on failure or timeout. */
export type Runner = (cmd: string, args: string[]) => Promise<string>;

const exec = promisify(execFile);
export const defaultRunner: Runner = async (cmd, args) => (await exec(cmd, args, { encoding: 'utf8', timeout: 20000, maxBuffer: 16 * 1024 * 1024 })).stdout;

export type DoctorDevice = { kind: DeviceKind; id: string; name: string; runtime?: string };

/** Android read commands, run with `adb -s <serial> shell <command>`. Read-only. */
export const ANDROID_PROBES: Record<string, string> = {
  model: 'getprop ro.product.model',
  release: 'getprop ro.build.version.release',
  wifi_on: 'settings get global wifi_on',
  mobile_data: 'settings get global mobile_data',
  airplane_mode_on: 'settings get global airplane_mode_on',
  low_power: 'settings get global low_power',
  zen_mode: 'settings get global zen_mode',
  stay_on_while_plugged_in: 'settings get global stay_on_while_plugged_in',
  protect_battery: 'settings get global protect_battery',
  power: 'dumpsys power',
  packages: 'pm list packages -3',
  meminfo: 'cat /proc/meminfo',
  uptime: 'cat /proc/uptime',
  battery: 'dumpsys battery',
  thermal: 'dumpsys thermalservice',
  cpu: 'for p in /sys/devices/system/cpu/cpu[0-9]*; do echo "${p##*/} $(cat $p/cpufreq/cpuinfo_max_freq) $(cat $p/cpufreq/scaling_max_freq)"; done',
};

export async function attempt(f: () => Promise<string>): Promise<Probe> {
  try {
    return { ok: true, out: await f() };
  } catch (e) {
    const err = e as Error & { stderr?: string };
    return { ok: false, error: (err.stderr?.trim() || err.message).split('\n')[0].slice(0, 200) };
  }
}

export async function probeAndroid(serial: string, run: Runner): Promise<Probes> {
  const entries = await Promise.all(Object.entries(ANDROID_PROBES).map(async ([k, cmd]) => [k, await attempt(() => run('adb', ['-s', serial, 'shell', cmd]))] as const));
  return Object.fromEntries(entries);
}

/** devicectl writes JSON only to a file (or /dev/stdout mixed with text), so go through a temp file. */
async function devicectlJson(run: Runner, args: string[]): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 'perfkit-doctor-'));
  const file = join(dir, 'out.json');
  try {
    await run('xcrun', ['devicectl', ...args, '--json-output', file, '-q']);
    return readFileSync(file, 'utf8');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function probeIosDevice(udid: string, run: Runner): Promise<Probes> {
  const [details, lockState] = await Promise.all([
    attempt(() => devicectlJson(run, ['device', 'info', 'details', '--device', udid])),
    attempt(() => devicectlJson(run, ['device', 'info', 'lockState', '--device', udid])),
  ]);
  return { details, lockState };
}

/** `adb devices -l` lines in state `device`: serial and model. */
export function parseAdbDevices(text: string): { id: string; name: string }[] {
  return text
    .split('\n')
    .slice(1)
    .map((l) => l.trim().split(/\s+/))
    .filter((p) => p[0] && p[1] === 'device')
    .map((p) => ({ id: p[0], name: p.find((x) => x.startsWith('model:'))?.slice(6).replace(/_/g, ' ') ?? p[0] }));
}

/** Physical devices from `devicectl list devices` JSON, and booted simulators from `simctl list devices booted -j`. */
export function parseDevicectlList(json: string): { id: string; name: string; state: string }[] {
  const devices = (JSON.parse(json)?.result?.devices ?? []) as { hardwareProperties?: { udid?: string; reality?: string }; deviceProperties?: { name?: string }; connectionProperties?: { tunnelState?: string }; properties?: { hardware?: { udid?: string; reality?: string }; state?: { name?: string }; connection?: { state?: string } }; identifier?: string }[];
  return devices
    .map((d) => ({ reality: d.properties?.hardware?.reality ?? d.hardwareProperties?.reality, id: d.properties?.hardware?.udid ?? d.hardwareProperties?.udid ?? d.identifier ?? '', name: d.properties?.state?.name ?? d.deviceProperties?.name ?? '', state: d.properties?.connection?.state ?? d.connectionProperties?.tunnelState ?? 'unknown' }))
    .filter((d) => d.reality === 'physical' && d.id)
    .map(({ id, name, state }) => ({ id, name: name || id, state }));
}

export function parseSimctlBooted(json: string): { id: string; name: string; runtime: string }[] {
  const groups = JSON.parse(json).devices as Record<string, { name: string; state: string; udid: string }[]>;
  return Object.entries(groups).flatMap(([rt, list]) =>
    list.filter((d) => d.state === 'Booted').map((d) => ({ id: d.udid, name: d.name, runtime: rt.replace(/^.*SimRuntime\./, '').replace(/-/g, '.').replace(/^iOS\./, 'iOS ') })),
  );
}

/** Connected devices: Android over adb, physical iPhones over devicectl, booted simulators. A missing tool just contributes none. */
export async function discoverDevices(run: Runner = defaultRunner): Promise<DoctorDevice[]> {
  const found: DoctorDevice[] = [];
  try {
    for (const d of parseAdbDevices(await run('adb', ['devices', '-l']))) found.push({ kind: 'android', ...d });
  } catch {
    /* no adb */
  }
  try {
    for (const d of parseDevicectlList(await devicectlJson(run, ['list', 'devices']))) found.push({ kind: 'ios-device', id: d.id, name: d.name });
  } catch {
    /* no devicectl */
  }
  try {
    for (const d of parseSimctlBooted(await run('xcrun', ['simctl', 'list', 'devices', 'booted', '-j']))) found.push({ kind: 'ios-simulator', ...d });
  } catch {
    /* no simctl */
  }
  return found;
}

/** Reads one device and builds its report. Never throws: failed reads become `unknown` rows. */
export async function doctorDevice(d: DoctorDevice, run: Runner = defaultRunner): Promise<DoctorReport> {
  let probes: Probes = {};
  let profile: DoctorReport['profile'];
  if (d.kind === 'android') {
    probes = await probeAndroid(d.id, run);
    profile = androidProfile(probes);
  } else if (d.kind === 'ios-device') {
    probes = await probeIosDevice(d.id, run);
    profile = iosDeviceProfile(probes);
  } else profile = simulatorProfile({ name: d.name, runtime: d.runtime, udid: d.id });
  return { id: d.id, name: d.name, kind: d.kind, profile, rows: buildRows(d.kind, probes) };
}
