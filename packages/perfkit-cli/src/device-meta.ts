/**
 * Device metadata recorded in each PerfReport: the device profile, its state before and after the measured runs, and the
 * `perf.environment()` request with what happened to each option. Pure half: probe outputs in, records out, plus the
 * formatting and the comparison warnings. The adb/devicectl reads live in device-meta-probe.ts. Parsers come from doctor.ts.
 * Every field is a `Reading`: a value, or why there is none. A failed probe never throws.
 */
import { cpuRange, parseCpu, parseIosDetails, parseSetting, parseThermal, type CpuCluster, type Probes } from './doctor.ts';
import type { EnvironmentConfig } from './environment.ts';
import type { EnvResult } from './env-run.ts';
import { buildOutcomes, legacyOutcome, type EnvTargetKind, type OptionOutcome, type PlanLine } from './environment-capabilities.ts';
import { cooldownProblem, profileExtras, THERMAL_NAMES, thermalChangeLabel, thermalNameOn, toDeviceState, type CooldownRecord, type LabPlatform, type LabWireState, type ThermalRecord } from './core/metrics/lab/state.ts';

export type Reading<T> = { value: T } | { unavailable: string };

/** `cpus` is a label like `cpu4-6`; frequencies in kHz. */
export type ClusterFreq = { cpus: string; maxKhz: number; capKhz: number };

export type DeviceProfile = {
  platform: 'android' | 'ios';
  model: Reading<string>;
  os: Reading<string>;
  cpuCores: Reading<number>;
  ramMb: Reading<number>;
  /** `cpuinfo_max_freq` per cluster (capKhz here is the current `scaling_max_freq`, see DeviceState for the readings that matter). */
  cpuMaxFreq: Reading<{ cpus: string; maxKhz: number }[]>;
  /** Samsung `protect_battery`. */
  chargeProtection: Reading<'on' | 'off'>;
  /** iOS: the screen's maximum frame rate (from the app). */
  maxFps?: Reading<number>;
};

export type DeviceState = {
  at: string;
  thermalStatus: Reading<number>;
  skinC: Reading<number>;
  batteryC: Reading<number>;
  apC: Reading<number>;
  batteryLevel: Reading<number>;
  charging: Reading<string>;
  lowPower: Reading<'on' | 'off'>;
  /** `scaling_max_freq` per cluster. */
  cpuCaps: Reading<ClusterFreq[]>;
  /** From the app's lab stream (iOS 3.6, Android 4.4). */
  /** Screen brightness, percent. */
  brightness?: Reading<number>;
  /** iOS: `os_proc_available_memory`, what the app may still allocate. Android: system-wide `MemoryInfo.availMem`. MB. */
  availableMemoryMb?: Reading<number>;
  /** wifi, cellular, wired, other or none (iOS NWPath, Android ConnectivityManager). */
  network?: Reading<string>;
  /** iOS Reduce Motion; Android animator duration scale 0. */
  reduceMotion?: Reading<'on' | 'off'>;
  /** iOS only: the app's idle timer is disabled (`perf.environment({ screen: 'awake' })`). */
  screenAwake?: Reading<'on' | 'off'>;
};

/** An environment option as recorded before 3.7. */
export type LegacyOptionOutcome = { option: string; status: EnvResult['status']; before?: string; after?: string; error?: string; outcome?: undefined };

export type EnvironmentRecord = {
  requested: EnvironmentConfig;
  /** `enforce` after resolving 'auto'. */
  enforce: 'warn' | 'fail';
  /** One outcome per declared option (3.7). Entries recorded before 3.7 carry `status` instead of `outcome`: read them with `outcomeLabel`. */
  options: (OptionOutcome | LegacyOptionOutcome)[];
  /** The target kind the plan was made for (3.7). */
  target?: EnvTargetKind;
  /** Why no option outcomes exist (no device known for the run). */
  note?: string;
};

export type DeviceMeta = {
  profile: DeviceProfile;
  /** Absent with `stateUnavailable` set when the platform has no readings (iOS). */
  state?: { before: DeviceState; after?: DeviceState };
  stateUnavailable?: string;
  environment?: EnvironmentRecord;
  /** `perf.environment({ cooldown })`: what this run's wait did. Absent when no cooldown was requested. */
  cooldown?: CooldownRecord;
  /** Thermal changes during the run (and the iteration they fell in) and the worst state reached. */
  thermal?: ThermalRecord;
};

const THERMAL = ['none', 'light', 'moderate', 'severe', 'critical', 'emergency', 'shutdown'];

function read<T>(f: () => T): Reading<T> {
  try {
    return { value: f() };
  } catch (e) {
    return { unavailable: (e as Error).message.split('\n')[0].slice(0, 200) };
  }
}
export const valueOf = <T>(r: Reading<T> | undefined): T | undefined => (r && 'value' in r ? r.value : undefined);
const need = (p: Probes, key: string): string => {
  const x = p[key];
  if (!x) throw new Error(`probe '${key}' was not run`);
  if (!x.ok) throw new Error(x.error);
  return x.out;
};
const nonEmpty = (s: string, what: string) => s.trim() || (() => { throw new Error(`empty ${what}`); })();

const clusters = (p: Probes): CpuCluster[] => parseCpu(need(p, 'cpu'));

/** Probe keys each builder reads (so the shell reads exactly these). */
export const ANDROID_PROFILE_KEYS = ['model', 'release', 'protect_battery', 'cpu'] as const;
/** Only what an app cannot read: skin/battery/AP temperatures (`dumpsys thermalservice`) and CPU frequency caps. Battery, saver and the rest come from the app (ticket 4.4). */
export const ANDROID_STATE_KEYS = ['thermal', 'cpu'] as const;

export function androidProfileMeta(p: Probes): DeviceProfile {
  return {
    platform: 'android',
    model: read(() => nonEmpty(need(p, 'model'), 'ro.product.model')),
    os: read(() => `Android ${nonEmpty(need(p, 'release'), 'ro.build.version.release')}`),
    cpuCores: read(() => clusters(p).reduce((n, c) => n + c.cpus.length, 0)),
    ramMb: { unavailable: 'RAM is read from the app (lab mode), which sent no device state' },
    cpuMaxFreq: read(() => clusters(p).map((c) => ({ cpus: cpuRange(c), maxKhz: c.maxKhz }))),
    chargeProtection: read(() => {
      const v = parseSetting(need(p, 'protect_battery'));
      if (v === undefined) throw new Error('no protect_battery setting (Samsung only)');
      return v === '1' ? 'on' : 'off';
    }),
  };
}

/** The adb half of the Android state; the in-app readings (battery, saver, ...) are laid over it by `withLabState`. */
export function androidStateMeta(p: Probes, at = new Date().toISOString()): DeviceState {
  const therm = () => parseThermal(need(p, 'thermal'));
  const temp = (name: string) => () => {
    const v = therm().temps[name];
    if (v === undefined) throw new Error(`no ${name} temperature in thermalservice`);
    return v;
  };
  const inApp: Reading<never> = { unavailable: 'the app sent no device state (needs a lab-mode build)' };
  return {
    at,
    thermalStatus: read(() => therm().status),
    skinC: read(temp('SKIN')),
    batteryC: read(temp('BAT')),
    apC: read(temp('AP')),
    batteryLevel: inApp,
    charging: inApp,
    lowPower: inApp,
    cpuCaps: read(() => clusters(p).map((c) => ({ cpus: cpuRange(c), maxKhz: c.maxKhz, capKhz: c.capKhz }))),
  };
}

/** iOS device: what `devicectl device info details` gives (model, OS, CPU count); the rest is unavailable. */
export function iosProfileMeta(p: Probes): DeviceProfile {
  const d = () => parseIosDetails(need(p, 'details'));
  const no = (what: string): Reading<never> => ({ unavailable: `${what} is not readable over devicectl` });
  return {
    platform: 'ios',
    model: read(() => { const x = d(); return x.model ?? x.name ?? (() => { throw new Error('no model'); })(); }),
    os: read(() => { const x = d(); if (!x.os) throw new Error('no OS version'); return `iOS ${x.os}`; }),
    cpuCores: read(() => { const x = d(); if (x.cores === undefined) throw new Error('no CPU count'); return x.cores; }),
    ramMb: no('RAM'),
    cpuMaxFreq: no('CPU frequency'),
    chargeProtection: no('charge protection'),
  };
}

/** Simulator or no-probe fallback: only a name is known. */
export function nameOnlyProfile(platform: 'android' | 'ios', model: string | undefined, why: string): DeviceProfile {
  const no: Reading<never> = { unavailable: why };
  return { platform, model: model ? { value: model } : no, os: no, cpuCores: no, ramMb: no, cpuMaxFreq: no, chargeProtection: no };
}

export const IOS_STATE_UNAVAILABLE = 'the app sent no device state (needs a lab-mode build of a perfkit-sdk that answers snapshot commands)';

/**
 * Puts the app's before/after snapshots (lab stream) into the meta, and the RAM and screen frame rate they carry into the profile.
 * iOS: in place of `stateUnavailable`. Android: laid over the adb state (temperatures, CPU caps) the meta already has. Without a
 * `before` the meta is returned as it was.
 */
export function withLabState(meta: DeviceMeta, before: LabWireState | undefined, after: LabWireState | undefined, now = new Date()): DeviceMeta {
  if (!before) return meta;
  const x = profileExtras(before);
  const profile = { ...meta.profile, ramMb: x.ramMb, maxFps: x.maxFps };
  const { stateUnavailable: _gone, ...rest } = meta;
  const at = now.toISOString();
  const platform = meta.profile.platform;
  const keep = platform === 'android' ? meta.state : undefined;
  const afterState = after ? toDeviceState(after, at, platform, keep?.after) : keep?.after;
  return { ...rest, profile, state: { before: toDeviceState(before, at, platform, keep?.before), ...(afterState ? { after: afterState } : {}) } };
}

/** Resolved environment request and one outcome per declared option (set / already set / checked ok / checked failed / checklist / unsupported). */
export function environmentRecord(cfg: EnvironmentConfig, enforce: 'warn' | 'fail', plan: PlanLine[], results: EnvResult[], opts: { target?: EnvTargetKind; cooldown?: CooldownRecord; note?: string } = {}): EnvironmentRecord {
  return {
    requested: cfg,
    enforce,
    options: buildOutcomes(plan, results, opts.cooldown),
    ...(opts.target ? { target: opts.target } : {}),
    ...(opts.note ? { note: opts.note } : {}),
  };
}

/** The outcome name of a recorded option, old entries included. */
export const outcomeLabel = (o: OptionOutcome | LegacyOptionOutcome): string => o.outcome ?? legacyOutcome(o.status);

// ---------------------------------------------------------------- formatting

const mhz = (khz: number) => `${Math.round(khz / 100) / 10} MHz`;
const num = (r: Reading<number> | undefined, digits = 1): string => (valueOf(r) === undefined ? '?' : String(Math.round(valueOf(r)! * 10 ** digits) / 10 ** digits));
const pair = (a: Reading<number> | undefined, b: Reading<number> | undefined, digits = 1) => (b === undefined ? num(a, digits) : `${num(a, digits)}→${num(b, digits)}`);

/** Clusters whose cap is below the hardware max, as `cpu4-6 66%`. */
export function capsOf(s: DeviceState | undefined): { cpus: string; pct: number }[] {
  return (valueOf(s?.cpuCaps) ?? []).filter((c) => c.capKhz < c.maxKhz).map((c) => ({ cpus: c.cpus, pct: Math.round((c.capKhz / c.maxKhz) * 100) }));
}
const capText = (s: DeviceState | undefined): string => {
  if (!s || valueOf(s.cpuCaps) === undefined) return 'caps ?';
  const c = capsOf(s);
  return c.length ? `cpu cap ${c.map((x) => `${x.cpus} ${x.pct}%`).join(', ')}` : 'no cpu cap';
};

const thermalWord = (r: Reading<number> | undefined, platform: LabPlatform = 'ios'): string => {
  const v = valueOf(r);
  return v === undefined ? '?' : thermalNameOn(platform, v) === 'unknown' ? '?' : thermalNameOn(platform, v);
};
const word = <T,>(a: Reading<T> | undefined, b: Reading<T> | undefined, f: (v: T) => string = String): string => {
  const x = valueOf(a) === undefined ? '?' : f(valueOf(a)!);
  const y = b === undefined ? undefined : valueOf(b) === undefined ? '?' : f(valueOf(b)!);
  return y === undefined || y === x ? x : `${x}→${y}`;
};
/** The app-reported part of the line: thermal state by name, battery, brightness, free memory, network, reduce motion, and (iOS) screen. */
function lineParts(b: DeviceState, a: DeviceState | undefined, platform: LabPlatform = 'ios'): string[] {
  const t = [thermalWord(b.thermalStatus, platform), a ? thermalWord(a.thermalStatus, platform) : undefined];
  return [
    `thermal ${t[1] === undefined || t[1] === t[0] ? t[0] : `${t[0]}→${t[1]}`}`,
    `battery ${word(b.batteryLevel, a?.batteryLevel, (v) => `${v}%`)} ${valueOf(a?.charging ?? b.charging) ?? ''}`.trim(),
    `brightness ${word(b.brightness, a?.brightness, (v) => `${v}%`)}`,
    `free mem ${word(b.availableMemoryMb, a?.availableMemoryMb, (v) => `${v} MB`)}`,
    `net ${word(b.network, a?.network)}`,
    `reduce motion ${word(b.reduceMotion, a?.reduceMotion)}`,
    ...(platform === 'ios' ? [`screen awake ${word(b.screenAwake, a?.screenAwake)}`] : []),
  ];
}

const lowPowerWord = (r: Reading<'on' | 'off'> | undefined) => `low power ${valueOf(r) ?? '?'}`;
const COOLDOWN_LABEL: Record<string, string> = { 'nominal-at-start': 'already nominal, did not wait', cooled: 'cooled to nominal', 'timed-out': 'TIMED OUT, measured anyway', unreadable: 'thermal state unreadable, did not wait' };

/**
 * What one run captured beyond the one-line summary, as plain lines for report.md and index.html: the full state before and
 * after, the cooldown wait, thermal changes and the worst state, and each environment option's outcome. On Android the state
 * lines also carry the adb-only readings (skin temperature, CPU caps). Empty for a run with no meta.
 */
export function runDeviceNotes(m: DeviceMeta | undefined): string[] {
  if (!m) return [];
  const platform = m.profile.platform;
  const out: string[] = [];
  const st = (label: string, s: DeviceState | undefined) => { if (s) out.push(`state ${label}: ${[lowPowerWord(s.lowPower), ...lineParts(s, undefined, platform), ...(platform === 'android' ? [`skin ${num(s.skinC)} °C`, capText(s)] : [])].join(' · ')}`); };
  if (m.state) { st('before', m.state.before); st('after', m.state.after); }
  else out.push(`state not recorded: ${m.stateUnavailable ?? 'unavailable'}`);
  const c = m.cooldown;
  if (c) out.push(`cooldown (timeout ${Math.round(c.timeoutMs / 1000)} s): thermal ${c.startState} when waiting started · waited ${(c.waitedMs / 1000).toFixed(1)} s · ${c.endState} when measuring began · ${COOLDOWN_LABEL[c.outcome] ?? c.outcome}`);
  if (m.thermal) out.push(`thermal: worst ${m.thermal.worst}${m.thermal.changes.length ? `; changes: ${m.thermal.changes.map(thermalChangeLabel).join('; ')}` : '; no change during the run'}`);
  for (const o of m.environment?.options ?? []) {
    const value = 'value' in o ? ` ${o.value}` : '';
    const detail = o.outcome === undefined ? (o.before || o.after ? ` (${[o.before, o.after].filter(Boolean).join(' → ')})` : '') : o.outcome === 'checklist' || o.outcome === 'unsupported' ? ` (${o.how})` : o.before || o.after ? ` (${[o.before, o.after].filter(Boolean).join(' → ')})` : '';
    out.push(`environment ${o.option}${value}: ${outcomeLabel(o)}${detail}${o.error ? ` — ${o.error}` : ''}`);
  }
  return out;
}

/** One short line: `SM-S908E · Android 15 · saver off · thermal 0→0 · skin 36.1→38.4 °C · cpu cap cpu4-6 66%`. */
export function deviceLine(m: DeviceMeta | undefined): string | undefined {
  if (!m) return undefined;
  const parts = [valueOf(m.profile.model) ?? 'unknown device', valueOf(m.profile.os) ?? 'OS ?'];
  const before = m.state?.before;
  const after = m.state?.after;
  if (!before) {
    const cores = valueOf(m.profile.cpuCores);
    if (cores !== undefined) parts.push(`${cores} cores`);
    parts.push(m.stateUnavailable ? 'state not read' : 'no state');
    return parts.join(' · ');
  }
  const saver = [valueOf(before.lowPower), valueOf(after?.lowPower)];
  parts.push(`saver ${saver[0] ?? '?'}${saver[1] && saver[1] !== saver[0] ? `→${saver[1]}` : ''}`);
  if (m.profile.platform === 'ios') return [...parts, ...lineParts(before, after)].join(' · ');
  parts.push(`thermal ${pair(before.thermalStatus, after?.thermalStatus, 0)}`);
  parts.push(`skin ${pair(before.skinC, after?.skinC)} °C`);
  parts.push(capText(after ?? before));
  return parts.join(' · ');
}

// ---------------------------------------------------------------- warnings

/** The run's measured state: `after` if present, else `before`. */
const latest = (m: DeviceMeta) => m.state?.after ?? m.state?.before;

/** iOS: thermal changes inside iteration windows, and a cooldown that did not reach nominal. */
function extraWarnings(m: DeviceMeta): string[] {
  const out = (m.thermal?.changes ?? []).map((c) => `thermal state changed ${thermalChangeLabel(c)}`);
  const cool = m.cooldown && cooldownProblem(m.cooldown);
  return cool ? [...out, cool] : out;
}

/** Problems visible in one report alone: non-zero thermal status, thermal change, saver on, CPU caps that changed during the run. */
export function reportWarnings(m: DeviceMeta | undefined): string[] {
  if (!m) return [];
  const out: string[] = [];
  const s = m.state;
  if (!s) return extraWarnings(m);
  const ios = m.profile.platform === 'ios';
  const t = [valueOf(s.before.thermalStatus), valueOf(s.after?.thermalStatus)];
  const hot = t.filter((x): x is number => x !== undefined && x > 0);
  const tn = (x: number | undefined) => (x === undefined ? '?' : ios ? (THERMAL_NAMES[x] ?? '?') : String(x));
  if (hot.length) out.push(`thermal status ${tn(t[0])}→${tn(t[1])} (${(ios ? THERMAL_NAMES : THERMAL)[Math.max(...hot)] ?? '?'}): the device was throttling`);
  else if (t[0] !== undefined && t[1] !== undefined && t[0] !== t[1]) out.push(`thermal status changed ${tn(t[0])}→${tn(t[1])} during the run`);
  const saver = [valueOf(s.before.lowPower), valueOf(s.after?.lowPower)];
  if (saver.includes('on')) out.push('battery saver was on (it lowers CPU limits and changes results)');
  out.push(...extraWarnings(m));
  // A steady cap is the device's normal state (the S22 caps mid/prime permanently): it shows in deviceLine, not as a warning.
  // A cap that moves during the run means the limits changed under the measurement.
  const capsTxt = (x: DeviceState | undefined) => capsOf(x).map((c) => `${c.cpus} ${c.pct}%`).join(', ') || 'none';
  if (s.after && valueOf(s.before.cpuCaps) !== undefined && valueOf(s.after.cpuCaps) !== undefined && capsTxt(s.before) !== capsTxt(s.after)) {
    out.push(`CPU frequency caps changed during the run: ${capsTxt(s.before)} → ${capsTxt(s.after)}`);
  }
  return out;
}

const capKey = (m: DeviceMeta) => capsOf(latest(m)).map((c) => `${c.cpus}:${c.pct}`).join(',') || (valueOf(latest(m)?.cpuCaps) === undefined ? '?' : 'none');
const thermalKey = (m: DeviceMeta) => {
  const s = m.state;
  const v = [valueOf(s?.before.thermalStatus), valueOf(s?.after?.thermalStatus)].filter((x): x is number => x !== undefined);
  return v.length ? String(Math.max(...v)) : '?';
};

/**
 * Warnings about reports that are shown or compared together: different devices, battery saver, thermal status or CPU caps.
 * Reports without metadata (older ones) are skipped. Each difference is one line naming the tests.
 */
export function compareWarnings(reports: { title: string; deviceMeta?: DeviceMeta }[]): string[] {
  const withMeta = reports.filter((r): r is { title: string; deviceMeta: DeviceMeta } => !!r.deviceMeta);
  if (withMeta.length < 2) return [];
  const out: string[] = [];
  const diff = (what: string, key: (m: DeviceMeta) => string | undefined) => {
    const groups = new Map<string, string[]>();
    for (const r of withMeta) {
      const k = key(r.deviceMeta);
      if (k === undefined) continue;
      groups.set(k, [...(groups.get(k) ?? []), r.title]);
    }
    if (groups.size > 1) out.push(`reports differ in ${what}: ${[...groups].map(([k, t]) => `${k} (${t.join(', ')})`).join(' vs ')}`);
  };
  diff('device', (m) => [valueOf(m.profile.model), valueOf(m.profile.os)].filter(Boolean).join(' ') || undefined);
  diff('battery saver', (m) => valueOf(m.state?.before.lowPower) ?? undefined);
  diff('thermal status', (m) => (m.state ? thermalKey(m) : undefined));
  diff('CPU caps', (m) => (m.state ? capKey(m) : undefined));
  return out;
}

/** `cpu4-6 2.5 MHz`-style label for a cluster's max frequency. */
export const freqLabel = (c: { cpus: string; maxKhz: number }) => `${c.cpus} ${mhz(c.maxKhz)}`;
