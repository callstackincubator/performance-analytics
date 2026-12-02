/**
 * `perf.device(...)` names the REFERENCE device: the one the budgets were measured on. A run on any other device still runs; its
 * budgets are reported as `not enforced`. This file is the one place that decides whether two devices count as the same (pure,
 * no I/O). `perfkit-cli budget capture` reuses `referenceFromRunDevice` to write what `matchReference` later accepts.
 */

export type DeviceKind = 'simulator' | 'emulator' | 'device';
export type DevicePlatform = 'ios' | 'android';

/** One platform's reference device, as `perf.device` takes it. `kind` is required; `os` is optional (another OS only warns). */
export type IosReference = { name: string; kind: 'simulator' | 'device'; os?: string };
export type AndroidReference = { name: string; kind: 'emulator' | 'device'; os?: string };
/** The only shape `perf.device` accepts: one object per platform (either key optional). */
export type DeviceInput = { ios?: IosReference; android?: AndroidReference };
/** A reference device, either platform. */
export type ReferenceSpec = IosReference | AndroidReference;

/** The device a run happened on, as far as it is known (a report's `runDevice`). */
export type RunDevice = {
  platform: DevicePlatform;
  kind: DeviceKind;
  /** Display name: a simulator's name, an emulator's AVD name, a phone's name. */
  name?: string;
  /** The hardware model: `ro.product.model` ("Pixel 8"), or the iOS model name. */
  model?: string;
  /** Simulator UDID, phone UDID or adb serial. */
  id?: string;
  /** "iOS 18.2", "Android 15". */
  os?: string;
};

export type ReferenceMatch = {
  /** Budgets count (pass/fail) only when true. */
  enforced: boolean;
  /** Why: same device by id, by name, by model, or why not. */
  basis: 'id' | 'name' | 'model' | 'kind' | 'other-model';
  /** One line for the console / report: what the reference is, what ran. */
  message: string;
  /** Extra notes that do not change `enforced` (different OS version). */
  warnings: string[];
};

/** Case-, whitespace- and underscore-insensitive: an AVD `Pixel_8` is the model `Pixel 8`. */
const norm = (s: string | undefined): string => (s ?? '').trim().replace(/[\s_]+/g, ' ').toLowerCase();
const KIND_LABEL: Record<DeviceKind, string> = { simulator: 'simulator', emulator: 'emulator', device: 'physical device' };

/** How a device is shown in messages: `Pixel 6 (emulator)`. */
export function describeRunDevice(d: RunDevice): string {
  const name = d.name ?? d.model ?? d.id ?? `unknown ${d.platform} device`;
  return `${name} (${KIND_LABEL[d.kind]}${d.os ? `, ${d.os}` : ''})`;
}

/** How a reference is shown in messages: `Pixel 8 (physical device)`. */
export function describeReference(r: ReferenceSpec): string {
  return `${r.name} (${KIND_LABEL[r.kind]})`;
}

/** What `budget capture` writes for a run: exactly the `perf.device` shape, for the run's platform. undefined when the device is unknown or its kind does not fit its platform. */
export function referenceFromRunDevice(d: RunDevice): DeviceInput | undefined {
  const name = d.kind === 'device' ? (d.model ?? d.name) : (d.name ?? d.model);
  if (!name) return undefined;
  const os = d.os ? { os: d.os } : {};
  if (d.platform === 'ios' && (d.kind === 'simulator' || d.kind === 'device')) return { ios: { name, kind: d.kind, ...os } };
  if (d.platform === 'android' && (d.kind === 'emulator' || d.kind === 'device')) return { android: { name, kind: d.kind, ...os } };
  return undefined;
}

/**
 * Whether budgets are enforced on `actual` given the reference `perf.device` named for its platform.
 * - the reference's name is the device's UDID / adb serial, or its name, or its model (case-, space- and `_`-insensitive, exact);
 * - and the kind is the same (a simulator's numbers are not a phone's);
 * - a different OS version never un-enforces: it only adds a warning (when the reference states an `os`).
 */
export function matchReference(reference: ReferenceSpec, actual: RunDevice): ReferenceMatch {
  const want = reference.name.trim();
  // plain names, as in "reference device Pixel 8, ran on Pixel 6"; the kind is spelled out only where it is the difference
  const plain = actual.name ?? actual.model ?? actual.id ?? `unknown ${actual.platform} device`;
  const byId = actual.id !== undefined && want.toLowerCase() === actual.id.toLowerCase();
  const byName = norm(want) !== '' && norm(want) === norm(actual.name);
  const byModel = norm(want) !== '' && norm(want) === norm(actual.model);
  if (!byId && !byName && !byModel) return { enforced: false, basis: 'other-model', message: `reference device ${reference.name}, ran on ${plain}: budgets not enforced`, warnings: [] };
  if (reference.kind !== actual.kind) {
    return { enforced: false, basis: 'kind', message: `reference device ${describeReference(reference)}, ran on ${plain} (${KIND_LABEL[actual.kind]}): budgets not enforced (${KIND_LABEL[reference.kind]} numbers are not ${KIND_LABEL[actual.kind]} numbers)`, warnings: [] };
  }
  const warnings = reference.os && actual.os && norm(reference.os) !== norm(actual.os) ? [`reference measured on ${reference.os}, this run is on ${actual.os}: budgets still enforced, but numbers can differ across OS versions`] : [];
  return { enforced: true, basis: byId ? 'id' : byName ? 'name' : 'model', message: `reference device ${reference.name}, ran on ${plain}: budgets enforced`, warnings };
}

/** The device name an agent-device session reports (`device` is a string, or an object with `name`). */
export function sessionDeviceName(sessionDevice: unknown): string | undefined {
  const n = typeof sessionDevice === 'string' ? sessionDevice : sessionDevice && typeof sessionDevice === 'object' ? (sessionDevice as { name?: unknown }).name : undefined;
  return typeof n === 'string' && n.trim() ? n.trim() : undefined;
}

/** The run's device from the e2e target and the profile read from it (model and OS are absent when that read failed). */
export function runDeviceOf(target: { platform: DevicePlatform; kind: DeviceKind; id?: string }, name: string | undefined, meta: { profile: { model: { value: string } | { unavailable: string }; os: { value: string } | { unavailable: string } } } | undefined): RunDevice {
  const model = meta && 'value' in meta.profile.model ? meta.profile.model.value : undefined;
  const os = meta && 'value' in meta.profile.os ? meta.profile.os.value : undefined;
  return {
    platform: target.platform,
    kind: target.kind,
    ...(name ? { name } : {}),
    // a simulator's "model" is only the name it was given: not a hardware model
    ...(model && target.kind === 'device' ? { model } : model && model !== name ? { model } : {}),
    ...(target.id ? { id: target.id } : {}),
    ...(os ? { os } : {}),
  };
}

/** The reference device a test declares for `platform`. */
export const referenceOf = (t: { devices?: DeviceInput }, platform: DevicePlatform): ReferenceSpec | undefined => t.devices?.[platform];

/** The distinct reference devices of these tests for `platform`, each with the tests that declare it. Tests without one are not listed. */
export function distinctReferences(tests: readonly { title: string; devices?: DeviceInput }[], platform: DevicePlatform): { reference: ReferenceSpec; titles: string[] }[] {
  const out = new Map<string, { reference: ReferenceSpec; titles: string[] }>();
  for (const t of tests) {
    const reference = referenceOf(t, platform);
    if (!reference) continue;
    const key = JSON.stringify({ name: norm(reference.name), kind: reference.kind, os: reference.os });
    const hit = out.get(key) ?? { reference, titles: [] };
    hit.titles.push(t.title);
    out.set(key, hit);
  }
  return [...out.values()];
}

/** The device a doctor report describes, for matching (read from its profile rows: model, OS/runtime). */
export function runDeviceFromDoctor(r: { id: string; name: string; kind: 'android' | 'ios-device' | 'ios-simulator'; profile: { label: string; value: string }[] }): RunDevice {
  const val = (label: string) => r.profile.find((p) => p.label === label && p.value !== 'unknown')?.value;
  if (r.kind === 'android') {
    const model = val('model');
    const rel = val('android');
    return { platform: 'android', kind: r.id.startsWith('emulator-') ? 'emulator' : 'device', name: r.name, ...(model ? { model } : {}), id: r.id, ...(rel ? { os: `Android ${rel}` } : {}) };
  }
  if (r.kind === 'ios-simulator') return { platform: 'ios', kind: 'simulator', name: r.name, id: r.id, ...(val('runtime') ? { os: val('runtime') } : {}) };
  const model = val('model')?.replace(/\s*\(.*\)\s*$/, '');
  const os = val('iOS')?.replace(/\s*\(.*\)\s*$/, '');
  return { platform: 'ios', kind: 'device', name: r.name, ...(model ? { model } : {}), id: r.id, ...(os ? { os: `iOS ${os}` } : {}) };
}

/**
 * Lines for `doctor` and `env plan`: the reference device(s) the tests declare and whether each of `devices` (the current device(s)) is one.
 * No reference: budgets are enforced everywhere.
 */
export function referenceStatusLines(refs: { reference: ReferenceSpec; titles: string[] }[], devices: readonly RunDevice[]): string[] {
  if (!refs.length) return ['Reference device: none declared (perf.device); budgets are enforced on every device.'];
  const out: string[] = [];
  for (const { reference, titles } of refs) {
    out.push(`Reference device: ${describeReference(reference)} (perf.device in ${titles.length > 3 ? `${titles.slice(0, 3).join(', ')} and ${titles.length - 3} more` : titles.join(', ')})`);
    if (!devices.length) out.push('  no connected device of this kind to compare with');
    for (const d of devices) {
      const m = matchReference(reference, d);
      out.push(`  ${plainName(d)}: ${m.enforced ? 'is the reference device: budgets enforced' : 'not the reference device: budgets not enforced'}${m.enforced ? '' : m.basis === 'kind' ? ` (${KIND_LABEL[d.kind]} vs ${KIND_LABEL[reference.kind]})` : ''}`);
      for (const w of m.warnings) out.push(`    ⚠ ${w}`);
    }
  }
  return out;
}
const plainName = (d: RunDevice) => d.name ?? d.model ?? d.id ?? `unknown ${d.platform} device`;

/** A discovered device (adb / devicectl / booted simulator) as a RunDevice, from what discovery alone knows (adb's name is the model). */
export function runDeviceFromDiscovered(d: { kind: 'android' | 'ios-device' | 'ios-simulator'; id: string; name: string; runtime?: string }): RunDevice {
  if (d.kind === 'android') return { platform: 'android', kind: d.id.startsWith('emulator-') ? 'emulator' : 'device', name: d.name, model: d.name, id: d.id };
  if (d.kind === 'ios-simulator') return { platform: 'ios', kind: 'simulator', name: d.name, id: d.id, ...(d.runtime ? { os: d.runtime } : {}) };
  return { platform: 'ios', kind: 'device', name: d.name, id: d.id };
}

const KINDS: Record<DevicePlatform, readonly DeviceKind[]> = { ios: ['simulator', 'device'], android: ['emulator', 'device'] };
const KIND_UNION: Record<DevicePlatform, string> = { ios: "'simulator' | 'device'", android: "'emulator' | 'device'" };
const q = (s: string) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

/** The migration line for a pre-5.4 `perf.device` call; fills in the platform and kind where the name makes them clear, else a placeholder. */
function migration(input: unknown): string {
  const guessPlatform = (name: string): DevicePlatform | undefined => (/iphone|ipad/i.test(name) ? 'ios' : /pixel|galaxy|samsung|^sm[ -]|emulator|oneplus|xiaomi|sdk[ _]gphone/i.test(name) ? 'android' : undefined);
  const guessKind = (platform: DevicePlatform | undefined, name: string): string => (platform === 'ios' ? "'simulator'" : platform === 'android' && /emulator|^sdk[ _]gphone|_/i.test(name) ? "'emulator'" : platform ? KIND_UNION[platform] : "'simulator' | 'emulator' | 'device'");
  const use = (platform: DevicePlatform | undefined, name: string, kind?: string) => `perf.device({ ${platform ?? '<ios|android>'}: { name: ${q(name)}, kind: ${kind ?? guessKind(platform, name)} } })`;
  if (typeof input === 'string') return `perf.device(${q(input)}) is no longer supported: use ${use(guessPlatform(input), input)}`;
  if (input && typeof input === 'object' && typeof (input as { name?: unknown }).name === 'string') {
    const { name, kind } = input as { name: string; kind?: unknown };
    return `perf.device({ name: ${q(name)}${typeof kind === 'string' ? `, kind: ${q(kind)}` : ''} }) is no longer supported: use ${use(guessPlatform(name), name, typeof kind === 'string' ? q(kind) : undefined)}`;
  }
  const o = (input ?? {}) as Record<string, unknown>;
  const bad = (['ios', 'android'] as const).find((pl) => typeof o[pl] === 'string');
  if (bad) return `perf.device({ ${bad}: ${q(o[bad] as string)} }) is no longer supported: use ${use(bad, o[bad] as string)}`;
  return "perf.device({ ios?, android? }): use perf.device({ ios: { name: 'iPhone 17 Pro', kind: 'simulator' }, android: { name: 'Pixel 8', kind: 'device' } })";
}

/** Validates what `perf.device` was called with and returns it trimmed. Throws one clear line for an old form or a bad value. */
export function parseDeviceInput(input: unknown): DeviceInput {
  const fail = (msg: string): never => { throw new Error(msg); };
  const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
  if (!isObj(input) || typeof input.name === 'string') return fail(migration(input));
  const keys = Object.keys(input);
  const unknown = keys.find((k) => k !== 'ios' && k !== 'android');
  if (unknown) return fail(`perf.device({ ios?, android? }): unknown platform '${unknown}' (use 'ios' or 'android')`);
  if (!keys.length) return fail(migration(input));
  const out: DeviceInput = {};
  for (const pl of keys as DevicePlatform[]) {
    const v = input[pl];
    if (typeof v === 'string') return fail(migration(input));
    if (!isObj(v)) return fail(`perf.device({ ${pl}: … }): expected { name: string, kind: ${KIND_UNION[pl]}, os?: string }`);
    const { name, kind, os, ...rest } = v;
    const extra = Object.keys(rest)[0];
    if (extra) return fail(`perf.device({ ${pl}: { … } }): unknown key '${extra}' (use name, kind, os)`);
    if (typeof name !== 'string' || !name.trim()) return fail(`perf.device({ ${pl}: { name } }): name is a non-empty device name, UDID or adb serial`);
    if (!(KINDS[pl] as readonly unknown[]).includes(kind)) return fail(`perf.device({ ${pl}: { kind } }): kind is required and is ${KIND_UNION[pl]}, got ${JSON.stringify(kind)}`);
    if (os !== undefined && (typeof os !== 'string' || !os.trim())) return fail(`perf.device({ ${pl}: { os } }): os is a non-empty string like 'iOS 26.0' (or leave it out)`);
    (out as Record<string, ReferenceSpec>)[pl] = { name: name.trim(), kind: kind as never, ...(os ? { os: (os as string).trim() } : {}) };
  }
  return out;
}
