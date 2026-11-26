/**
 * Shell half of device-meta.ts: reads the device profile and state through the doctor probes, with a hard time limit.
 * Read-only. Never throws: a failure or timeout becomes `unavailable` readings.
 */
import { attempt, ANDROID_PROBES, defaultRunner, probeIosDevice, type Runner } from './doctor-probe.ts';
import type { Probes } from './doctor.ts';
import { ANDROID_PROFILE_KEYS, ANDROID_STATE_KEYS, androidProfileMeta, androidStateMeta, iosProfileMeta, IOS_STATE_UNAVAILABLE, nameOnlyProfile, type DeviceMeta, type DeviceProfile, type DeviceState } from './device-meta.ts';

export type MetaTarget = { platform?: string; kind?: string; id?: string };

/** Per read (profile+state in one batch). Measured ~0.5 s on a phone; the limit only bounds a hung adb. */
export const READ_TIMEOUT_MS = 6000;

async function withTimeout<T>(p: Promise<T>, ms: number, onTimeout: () => T): Promise<T> {
  let t: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([p, new Promise<T>((r) => (t = setTimeout(() => r(onTimeout()), ms)))]);
  } finally {
    clearTimeout(t);
  }
}

async function probeKeys(serial: string, keys: readonly string[], run: Runner): Promise<Probes> {
  const uniq = [...new Set(keys)];
  return Object.fromEntries(await Promise.all(uniq.map(async (k) => [k, await attempt(() => run('adb', ['-s', serial, 'shell', ANDROID_PROBES[k]]))] as const)));
}

const timedOut: Probes = Object.fromEntries([...ANDROID_PROFILE_KEYS, ...ANDROID_STATE_KEYS].map((k) => [k, { ok: false as const, error: `timed out after ${READ_TIMEOUT_MS} ms` }]));

/** Profile and the "before" state, read together (they share probes). */
export async function readDeviceStart(target: MetaTarget | undefined, fallbackName?: string, run: Runner = defaultRunner): Promise<DeviceMeta> {
  try {
    if (target?.platform === 'android' && target.id) {
      const serial = target.id;
      const probes = await withTimeout(probeKeys(serial, [...ANDROID_PROFILE_KEYS, ...ANDROID_STATE_KEYS], run), READ_TIMEOUT_MS, () => timedOut);
      return { profile: androidProfileMeta(probes), state: { before: androidStateMeta(probes) } };
    }
    if (target?.platform === 'ios' && target.kind !== 'simulator' && target.id) {
      const probes = await withTimeout(probeIosDevice(target.id, run), READ_TIMEOUT_MS, () => ({ details: { ok: false as const, error: `timed out after ${READ_TIMEOUT_MS} ms` } }) as Probes);
      return { profile: iosProfileMeta(probes), stateUnavailable: IOS_STATE_UNAVAILABLE };
    }
    const platform = target?.platform === 'ios' ? 'ios' : 'android';
    const why = target ? `${target.kind ?? target.platform} has no device to read` : 'no device known for this run';
    return { profile: nameOnlyProfile(platform, fallbackName, why), stateUnavailable: why };
  } catch (e) {
    const why = `device read failed: ${(e as Error).message.split('\n')[0].slice(0, 160)}`;
    return { profile: nameOnlyProfile(target?.platform === 'ios' ? 'ios' : 'android', fallbackName, why), stateUnavailable: why };
  }
}

/** The "after" state (Android only; undefined elsewhere). */
export async function readDeviceEnd(target: MetaTarget | undefined, run: Runner = defaultRunner): Promise<DeviceState | undefined> {
  if (target?.platform !== 'android' || !target.id) return undefined;
  try {
    const probes = await withTimeout(probeKeys(target.id, ANDROID_STATE_KEYS, run), READ_TIMEOUT_MS, () => timedOut);
    return androidStateMeta(probes);
  } catch {
    return undefined;
  }
}

export type { DeviceProfile };
