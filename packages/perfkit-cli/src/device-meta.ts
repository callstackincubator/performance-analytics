/**
 * Device metadata recorded in each PerfReport: the device profile, its state before and after the measured runs, and the
 * `perf.environment()` request with what happened to each option. Pure half: probe outputs in, records out, plus the
 * formatting and the comparison warnings. The adb/devicectl reads live in device-meta-probe.ts. Parsers come from doctor.ts.
 * Every field is a `Reading`: a value, or why there is none. A failed probe never throws.
 */
import { cpuRange, parseBattery, parseCpu, parseIosDetails, parseMeminfo, parseSetting, parseThermal, type CpuCluster, type Probes } from './doctor.ts';
import type { EnvironmentConfig } from './environment.ts';
import type { EnvResult } from './env-run.ts';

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
};

export type EnvironmentRecord = {
  requested: EnvironmentConfig;
  /** `enforce` after resolving 'auto'. */
  enforce: 'warn' | 'fail';
  options: { option: string; status: EnvResult['status']; before?: string; after?: string; error?: string }[];
  /** Why no option statuses exist (iOS, no device known). */
  note?: string;
};

export type DeviceMeta = {
  profile: DeviceProfile;
  /** Absent with `stateUnavailable` set when the platform has no readings (iOS). */
  state?: { before: DeviceState; after?: DeviceState };
  stateUnavailable?: string;
  environment?: EnvironmentRecord;
};

const THERMAL = ['none', 'light', 'moderate', 'severe', 'critical', 'emergency', 'shutdown'];
const BATTERY_STATUS: Record<number, string> = { 1: 'unknown', 2: 'charging', 3: 'discharging', 4: 'not charging', 5: 'full' };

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
const onOff = (p: Probes, key: string): 'on' | 'off' => {
  const v = parseSetting(need(p, key));
  if (v === '1') return 'on';
  if (v === '0' || v === undefined) return 'off';
  throw new Error(`${key}: unexpected value '${v}'`);
};

const clusters = (p: Probes): CpuCluster[] => parseCpu(need(p, 'cpu'));

/** Probe keys each builder reads (so the shell reads exactly these). */
export const ANDROID_PROFILE_KEYS = ['model', 'release', 'meminfo', 'protect_battery', 'cpu'] as const;
export const ANDROID_STATE_KEYS = ['thermal', 'battery', 'low_power', 'cpu'] as const;

export function androidProfileMeta(p: Probes): DeviceProfile {
  return {
    platform: 'android',
    model: read(() => nonEmpty(need(p, 'model'), 'ro.product.model')),
    os: read(() => `Android ${nonEmpty(need(p, 'release'), 'ro.build.version.release')}`),
    cpuCores: read(() => clusters(p).reduce((n, c) => n + c.cpus.length, 0)),
    ramMb: read(() => Math.round(parseMeminfo(need(p, 'meminfo')).totalKb / 1024)),
    cpuMaxFreq: read(() => clusters(p).map((c) => ({ cpus: cpuRange(c), maxKhz: c.maxKhz }))),
    chargeProtection: read(() => {
      const v = parseSetting(need(p, 'protect_battery'));
      if (v === undefined) throw new Error('no protect_battery setting (Samsung only)');
      return v === '1' ? 'on' : 'off';
    }),
  };
}

export function androidStateMeta(p: Probes, at = new Date().toISOString()): DeviceState {
  const therm = () => parseThermal(need(p, 'thermal'));
  const temp = (name: string) => () => {
    const v = therm().temps[name];
    if (v === undefined) throw new Error(`no ${name} temperature in thermalservice`);
    return v;
  };
  const bat = () => parseBattery(need(p, 'battery'));
  return {
    at,
    thermalStatus: read(() => therm().status),
    skinC: read(temp('SKIN')),
    batteryC: read(temp('BAT')),
    apC: read(temp('AP')),
    batteryLevel: read(() => bat().level),
    charging: read(() => { const b = bat(); return `${BATTERY_STATUS[b.status] ?? b.status}${b.usb ? ', USB' : ''}${b.ac ? ', AC' : ''}`; }),
    lowPower: read(() => onOff(p, 'low_power')),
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

export const IOS_STATE_UNAVAILABLE = 'iOS state readings (thermal, temperatures, battery, frequency caps) are not implemented yet';

/** Resolved environment request and the per-option outcome from the apply step. */
export function environmentRecord(cfg: EnvironmentConfig, enforce: 'warn' | 'fail', results: EnvResult[], note?: string): EnvironmentRecord {
  return {
    requested: cfg,
    enforce,
    options: results.map((r) => ({ option: r.option, status: r.status, before: r.before, after: r.after, ...(r.error ? { error: r.error } : {}) })),
    ...(note ? { note } : {}),
  };
}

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
  parts.push(`thermal ${pair(before.thermalStatus, after?.thermalStatus, 0)}`);
  parts.push(`skin ${pair(before.skinC, after?.skinC)} °C`);
  parts.push(capText(after ?? before));
  return parts.join(' · ');
}

// ---------------------------------------------------------------- warnings

/** The run's measured state: `after` if present, else `before`. */
const latest = (m: DeviceMeta) => m.state?.after ?? m.state?.before;

/** Problems visible in one report alone: non-zero thermal status, thermal change, saver on, CPU caps that changed during the run. */
export function reportWarnings(m: DeviceMeta | undefined): string[] {
  const s = m?.state;
  if (!m || !s) return [];
  const out: string[] = [];
  const t = [valueOf(s.before.thermalStatus), valueOf(s.after?.thermalStatus)];
  const hot = t.filter((x): x is number => x !== undefined && x > 0);
  if (hot.length) out.push(`thermal status ${t[0] ?? '?'}→${t[1] ?? '?'} (${THERMAL[Math.max(...hot)] ?? '?'}): the device was throttling`);
  else if (t[0] !== undefined && t[1] !== undefined && t[0] !== t[1]) out.push(`thermal status changed ${t[0]}→${t[1]} during the run`);
  const saver = [valueOf(s.before.lowPower), valueOf(s.after?.lowPower)];
  if (saver.includes('on')) out.push('battery saver was on (it lowers CPU limits and changes results)');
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
