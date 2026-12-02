/**
 * `perfkit-cli doctor`: what perfkit-cli can control, only check, or not touch on a device, plus the device's current readings.
 * Read-only. This file is pure (platform + probe outputs in, report out); the shell reads live in doctor-probe.ts.
 */

import { CAPABILITIES, type CapId, type EnvAction, type EnvTargetKind } from './environment-capabilities.ts';

export type DeviceKind = 'android' | 'ios-simulator' | 'ios-device';

export type OptionId = 'network' | 'airplane' | 'lowPower' | 'screenAwake' | 'doNotDisturb' | 'otherApps' | 'install' | 'reboot' | 'cooldown' | 'chargeProtection';

export type Status = 'controlled' | 'in-app' | 'checked' | 'checklist' | 'on-hold' | 'unavailable' | 'not-applicable' | 'unknown';

export type Row = { option: OptionId; label: string; status: Status; reading: string; note?: string; error?: string };

/** The raw result of one shell read: its stdout, or why it failed. */
export type Probe = { ok: true; out: string } | { ok: false; error: string };
export type Probes = Partial<Record<string, Probe>>;

export type DoctorReport = {
  id: string;
  name: string;
  kind: DeviceKind;
  profile: { label: string; value: string; error?: string }[];
  rows: Row[];
  /** Lab-mode checks, filled by the CLI (see doctor-lab.ts). */
  lab?: { label: string; ok: boolean; detail: string }[];
  /** The project's reference device(s) (`perf.device`) and whether this device is one. Absent when the contracts could not be loaded. */
  reference?: string[];
};

const LABELS: Record<OptionId, string> = {
  network: 'network',
  airplane: 'airplane mode',
  lowPower: 'low power',
  screenAwake: 'screen awake',
  doNotDisturb: 'do not disturb',
  otherApps: 'close other apps',
  install: 'install (keep/clear-data/fresh)',
  reboot: 'reboot (before suite)',
  cooldown: 'cooldown / thermal',
  chargeProtection: 'charge protection',
};
export const OPTION_ORDER = Object.keys(LABELS) as OptionId[];

/** Doctor option -> the capability-table rows it shows (environment-capabilities.ts). Options with no `perf.environment` option are listed in EXTRA. */
const CAP_OF: Partial<Record<OptionId, CapId>> = { network: 'network:online', airplane: 'network:airplane', lowPower: 'lowPower', screenAwake: 'screen', doNotDisturb: 'doNotDisturb:on', otherApps: 'otherApps', install: 'install:clear-data', cooldown: 'cooldown' };
const KIND_OF: Record<DeviceKind, EnvTargetKind> = { android: 'android-device', 'ios-simulator': 'ios-simulator', 'ios-device': 'ios-device' };
const STATUS_OF: Record<EnvAction, Status> = { set: 'controlled', check: 'checked', checklist: 'checklist', unsupported: 'not-applicable' };

/** Controls with no `perf.environment` option: not in the capability table, so listed here. */
const EXTRA: Record<'reboot' | 'chargeProtection', Record<DeviceKind, { status: Status; note?: string }>> = {
  reboot: { android: { status: 'controlled' }, 'ios-simulator': { status: 'not-applicable' }, 'ios-device': { status: 'controlled', note: 'returns locked, needs a passcode' } },
  chargeProtection: { android: { status: 'controlled' }, 'ios-simulator': { status: 'not-applicable' }, 'ios-device': { status: 'unavailable', note: 'no devicectl control' } },
};

/** Status per option for each platform kind: derived from the capability table (`set` via the app shows as `in-app`), so doctor and perf.environment cannot drift. Android charge protection is decided by its probe. */
export function matrixCell(kind: DeviceKind, option: OptionId): { status: Status; note?: string } {
  const cap = CAP_OF[option];
  if (!cap) return EXTRA[option as 'reboot' | 'chargeProtection'][kind];
  const cell = CAPABILITIES[cap][KIND_OF[kind]];
  const status: Status = cell.action === 'set' && cell.via === 'app' ? 'in-app' : STATUS_OF[cell.action];
  const offline = option === 'network' ? ` (offline: ${CAPABILITIES['network:offline'][KIND_OF[kind]].action}, airplane: ${CAPABILITIES['network:airplane'][KIND_OF[kind]].action})` : '';
  return { status, note: `${cell.how}${offline}` };
}

// ---------------------------------------------------------------- parsers (pure; throw on unexpected output)

/** `settings get global x` → the value, or undefined when the key is absent (`null`). */
export function parseSetting(out: string): string | undefined {
  const v = out.trim();
  if (!v) throw new Error('empty output');
  return v === 'null' ? undefined : v;
}

export function parseInt10(out: string, what: string): number {
  const n = Number.parseInt(out.trim(), 10);
  if (Number.isNaN(n)) throw new Error(`${what}: expected a number, got '${out.trim().slice(0, 40)}'`);
  return n;
}

export function parseWakefulness(out: string): string {
  const m = /mWakefulness=(\w+)/.exec(out);
  if (!m) throw new Error('no mWakefulness in dumpsys power');
  return m[1];
}

export function parseThermal(out: string): { status: number; temps: Record<string, number> } {
  const s = /Thermal Status:\s*(\d+)/.exec(out);
  if (!s) throw new Error('no "Thermal Status:" in dumpsys thermalservice');
  const temps: Record<string, number> = {};
  for (const m of out.matchAll(/Temperature\{mValue=(-?[\d.]+),[^}]*?mName=(\w+)/g)) if (!(m[2] in temps)) temps[m[2]] = Number(m[1]);
  return { status: Number(s[1]), temps };
}

export function parseBattery(out: string): { level: number; status: number; usb: boolean; ac: boolean } {
  const num = (k: string) => {
    const m = new RegExp(`^\\s*${k}:\\s*(-?\\d+)`, 'm').exec(out);
    if (!m) throw new Error(`no '${k}' in dumpsys battery`);
    return Number(m[1]);
  };
  return { level: num('level'), status: num('status'), usb: /USB powered:\s*true/.test(out), ac: /AC powered:\s*true/.test(out) };
}

export function parseMeminfo(out: string): { totalKb: number; availableKb?: number } {
  const t = /^MemTotal:\s*(\d+)\s*kB/m.exec(out);
  if (!t) throw new Error('no MemTotal in /proc/meminfo');
  const a = /^MemAvailable:\s*(\d+)\s*kB/m.exec(out);
  return { totalKb: Number(t[1]), availableKb: a ? Number(a[1]) : undefined };
}

export type CpuCluster = { cpus: number[]; maxKhz: number; capKhz: number };

/** Lines of `cpuN <cpuinfo_max_freq> <scaling_max_freq>` → one entry per cluster (cpus sharing both values). */
export function parseCpu(out: string): CpuCluster[] {
  const byKey = new Map<string, CpuCluster>();
  for (const line of out.split('\n')) {
    const m = /^cpu(\d+)\s+(\d+)\s+(\d+)\s*$/.exec(line.trim());
    if (!m) continue;
    const [cpu, maxKhz, capKhz] = [Number(m[1]), Number(m[2]), Number(m[3])];
    const key = `${maxKhz}`;
    const c = byKey.get(key) ?? { cpus: [], maxKhz, capKhz };
    c.cpus.push(cpu);
    c.capKhz = Math.min(c.capKhz, capKhz);
    byKey.set(key, c);
  }
  if (!byKey.size) throw new Error('no cpufreq lines');
  return [...byKey.values()].sort((a, b) => a.maxKhz - b.maxKhz);
}

export const cpuRange = (c: CpuCluster) => (c.cpus.length > 1 ? `cpu${c.cpus[0]}-${c.cpus[c.cpus.length - 1]}` : `cpu${c.cpus[0]}`);

export function parsePackages(out: string): number {
  return out.split('\n').filter((l) => l.trim().startsWith('package:')).length;
}

export function parseUptime(out: string): number {
  const n = Number.parseFloat(out.trim().split(/\s+/)[0]);
  if (Number.isNaN(n)) throw new Error(`/proc/uptime: got '${out.trim().slice(0, 40)}'`);
  return n;
}

/** devicectl wraps some values: {stringValue}, {name}, or a one-key enum object like {enabled:{...}}. */
function plain(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'object') return String(v);
  const o = v as Record<string, unknown>;
  if (typeof o.stringValue === 'string') return o.stringValue;
  if (typeof o.name === 'string') return o.name;
  const keys = Object.keys(o);
  return keys.length === 1 ? keys[0] : undefined;
}

export type IosDetails = { name?: string; model?: string; productType?: string; os?: string; build?: string; storageGB?: number; cpu?: string; cores?: number; developerMode?: string; bootState?: string; connection?: string };

/** `devicectl device info details --json-output`. Reads the `properties` dictionary, falling back to the deprecated fields. */
export function parseIosDetails(json: string): IosDetails {
  const r = JSON.parse(json)?.result;
  if (!r || typeof r !== 'object') throw new Error('no result in devicectl JSON');
  const p = r.properties ?? {};
  const hw = p.hardware ?? r.hardwareProperties ?? {};
  const sw = p.software ?? {};
  const st = p.state ?? r.deviceProperties ?? {};
  const out: IosDetails = {
    name: st.name,
    model: hw.marketingName,
    productType: hw.productType,
    os: plain(sw.osVersionNumber ?? r.deviceProperties?.osVersionNumber),
    build: plain(sw.osBuildVersions?.buildVersion ?? sw.osBuildVersions?.[0] ?? r.deviceProperties?.osBuildUpdate),
    storageGB: typeof hw.internalStorageCapacity === 'number' ? Math.round(hw.internalStorageCapacity / 1e9) : undefined,
    cores: hw.cpuCount?.logicalCores,
    cpu: (hw.cpuType?.name ?? r.hardwareProperties?.cpuType?.name) as string | undefined,
    developerMode: plain(st.developerModeStatus),
    bootState: plain(st.bootState),
    connection: plain(p.connection?.state) ?? r.connectionProperties?.tunnelState,
  };
  if (!out.model && !out.name) throw new Error('devicectl JSON has no model or name');
  return out;
}

export function parseLockState(json: string): { passcodeRequired?: boolean; unlockedSinceBoot?: boolean } {
  const r = JSON.parse(json)?.result;
  if (!r || typeof r !== 'object') throw new Error('no result in devicectl JSON');
  return { passcodeRequired: r.passcodeRequired, unlockedSinceBoot: r.unlockedSinceBoot };
}

// ---------------------------------------------------------------- formatting helpers

const fmtMhz = (khz: number) => (khz < 1000 ? `${khz} kHz` : `${Math.round(khz / 100) / 10} MHz`);
const fmtMb = (kb: number) => `${Math.round(kb / 1024).toLocaleString('en-US')} MB`;
const THERMAL = ['none', 'light', 'moderate', 'severe', 'critical', 'emergency', 'shutdown'];
const BATTERY_STATUS: Record<number, string> = { 1: 'unknown', 2: 'charging', 3: 'discharging', 4: 'not charging', 5: 'full' };
const ZEN: Record<string, string> = { '0': 'off', '1': 'priority only', '2': 'total silence', '3': 'alarms only' };
const onOff = (v: string | undefined) => (v === '1' ? 'on' : v === '0' ? 'off' : (v ?? 'not set'));
const fmtUptime = (s: number) => (s >= 86400 ? `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h` : s >= 3600 ? `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m` : `${Math.floor(s / 60)}m`);

/** A probe's output, or throws with the probe's own error. */
function need(probes: Probes, key: string): string {
  const p = probes[key];
  if (!p) throw new Error(`probe '${key}' was not run`);
  if (!p.ok) throw new Error(p.error);
  return p.out;
}

type Entry<T> = { value: T; error?: string };
function attempt<T>(f: () => T, fallback: T): Entry<T> {
  try {
    return { value: f() };
  } catch (e) {
    return { value: fallback, error: (e as Error).message.split('\n')[0].slice(0, 200) };
  }
}

// ---------------------------------------------------------------- readings per option

type Reading = { reading: string; override?: Status; note?: string };

function androidReading(option: OptionId, probes: Probes): Reading {
  switch (option) {
    case 'network': {
      const wifi = parseSetting(need(probes, 'wifi_on'));
      const data = parseSetting(need(probes, 'mobile_data'));
      return { reading: `wifi ${onOff(wifi)}, mobile data ${onOff(data)}` };
    }
    case 'airplane':
      return { reading: onOff(parseSetting(need(probes, 'airplane_mode_on'))) };
    case 'lowPower':
      return { reading: onOff(parseSetting(need(probes, 'low_power'))) };
    case 'screenAwake': {
      const wake = parseWakefulness(need(probes, 'power'));
      const stay = parseSetting(need(probes, 'stay_on_while_plugged_in'));
      return { reading: `${wake}, stay_on_while_plugged_in=${stay ?? 'not set'}` };
    }
    case 'doNotDisturb': {
      const z = parseSetting(need(probes, 'zen_mode')) ?? '0';
      return { reading: ZEN[z] ?? `zen_mode ${z}` };
    }
    case 'otherApps': {
      const n = parsePackages(need(probes, 'packages'));
      const m = parseMeminfo(need(probes, 'meminfo'));
      return { reading: `${n} third-party apps, ${m.availableKb !== undefined ? fmtMb(m.availableKb) : '?'} available` };
    }
    case 'install':
      return { reading: '-', note: 'adb install / pm clear / pm uninstall' };
    case 'reboot':
      return { reading: `up ${fmtUptime(parseUptime(need(probes, 'uptime')))}`, note: 'adb reboot' };
    case 'cooldown': {
      const t = parseThermal(need(probes, 'thermal'));
      const skin = t.temps.SKIN;
      return { reading: `status ${t.status} (${THERMAL[t.status] ?? '?'}), skin ${skin !== undefined ? `${skin} °C` : 'n/a'}`, note: "status and skin read over adb; the opt-in cooldown waits on the app's own thermal status" };
    }
    case 'chargeProtection': {
      const v = parseSetting(need(probes, 'protect_battery'));
      return v === undefined ? { reading: 'no protect_battery setting', override: 'unavailable', note: 'Samsung only' } : { reading: onOff(v), note: 'Samsung protect_battery' };
    }
  }
}

function buildRow(kind: DeviceKind, option: OptionId, probes: Probes): Row {
  const base = matrixCell(kind, option);
  const row: Row = { option, label: LABELS[option], status: base.status, reading: '', note: base.note };
  if (kind === 'ios-simulator') return { ...row, reading: base.status === 'not-applicable' ? '-' : '-' };
  if (kind === 'ios-device') {
    const inApp = option === 'lowPower' || option === 'cooldown' || option === 'network' || option === 'screenAwake';
    return { ...row, reading: inApp ? 'in-app only' : '-' };
  }
  const r = attempt<Reading>(() => androidReading(option, probes), { reading: 'unknown' });
  if (r.error) return { ...row, status: 'unknown', reading: 'unknown', note: undefined, error: r.error };
  return { ...row, status: r.value.override ?? row.status, reading: r.value.reading, note: r.value.note ?? row.note };
}

/** The capability matrix: a pure function of platform kind and the probe outputs. */
export function buildRows(kind: DeviceKind, probes: Probes): Row[] {
  return OPTION_ORDER.map((o) => buildRow(kind, o, probes));
}

// ---------------------------------------------------------------- device profile

type Profile = DoctorReport['profile'];

function line(label: string, f: () => string): Profile[number] {
  const r = attempt(f, 'unknown');
  return r.error ? { label, value: 'unknown', error: r.error } : { label, value: r.value };
}

export function androidProfile(probes: Probes): Profile {
  const mem = () => parseMeminfo(need(probes, 'meminfo'));
  const bat = () => parseBattery(need(probes, 'battery'));
  const therm = () => parseThermal(need(probes, 'thermal'));
  return [
    line('model', () => need(probes, 'model').trim() || (() => { throw new Error('empty ro.product.model'); })()),
    line('android', () => need(probes, 'release').trim() || (() => { throw new Error('empty ro.build.version.release'); })()),
    line('cpu max freq', () => parseCpu(need(probes, 'cpu')).map((c) => `${cpuRange(c)} ${fmtMhz(c.maxKhz)}`).join(', ')),
    line('scaling_max_freq', () => parseCpu(need(probes, 'cpu')).map((c) => `${cpuRange(c)} ${fmtMhz(c.capKhz)}${c.capKhz < c.maxKhz ? ` (${Math.round((c.capKhz / c.maxKhz) * 100)}%)` : ''}`).join(', ')),
    line('MemTotal', () => fmtMb(mem().totalKb)),
    line('thermal status', () => { const t = therm(); return `${t.status} (${THERMAL[t.status] ?? '?'})`; }),
    line('skin temperature', () => { const s = therm().temps.SKIN; if (s === undefined) throw new Error('no SKIN temperature in thermalservice'); return `${s} °C`; }),
    line('battery', () => { const b = bat(); return `${b.level}%, ${BATTERY_STATUS[b.status] ?? b.status}${b.usb ? ', USB' : ''}${b.ac ? ', AC' : ''}`; }),
    line('low_power', () => onOff(parseSetting(need(probes, 'low_power')))),
  ];
}

export function iosDeviceProfile(probes: Probes): Profile {
  const d = () => parseIosDetails(need(probes, 'details'));
  return [
    line('model', () => { const x = d(); return `${x.model ?? x.name} (${x.productType ?? '?'})`; }),
    line('name', () => d().name ?? '-'),
    line('iOS', () => { const x = d(); return `${x.os ?? '?'}${x.build ? ` (${x.build})` : ''}`; }),
    line('cpu', () => { const x = d(); return `${x.cpu ?? '?'}, ${x.cores ?? '?'} cores`; }),
    line('storage', () => `${d().storageGB ?? '?'} GB`),
    line('developer mode', () => d().developerMode ?? '?'),
    line('connection', () => d().connection ?? '?'),
    line('lock state', () => {
      const l = parseLockState(need(probes, 'lockState'));
      return `passcodeRequired=${l.passcodeRequired}, unlockedSinceBoot=${l.unlockedSinceBoot} (unreliable after reboot)`;
    }),
  ];
}

export function simulatorProfile(info: { name: string; runtime?: string; udid: string }): Profile {
  return [
    { label: 'model', value: info.name },
    { label: 'runtime', value: info.runtime ?? 'unknown' },
    { label: 'udid', value: info.udid },
  ];
}

// ---------------------------------------------------------------- report + rendering

const STATUS_TEXT: Record<Status, string> = {
  controlled: 'controlled',
  'in-app': 'in-app',
  checked: 'check only',
  checklist: 'checklist',
  'on-hold': 'on hold',
  unavailable: 'unavailable',
  'not-applicable': 'n/a',
  unknown: 'unknown',
};

export function renderReport(r: DoctorReport): string {
  const out: string[] = [`${r.name}  (${r.kind}, ${r.id})`];
  const w = Math.max(...r.profile.map((p) => p.label.length));
  for (const p of r.profile) out.push(`  ${p.label.padEnd(w)}  ${p.value}${p.error ? `  [${p.error}]` : ''}`);
  if (r.reference?.length) out.push('', ...r.reference.map((l) => `  ${l}`));
  out.push('');
  const lw = Math.max(...r.rows.map((x) => x.label.length));
  const sw = Math.max(...r.rows.map((x) => STATUS_TEXT[x.status].length));
  out.push(`  ${'option'.padEnd(lw)}  ${'status'.padEnd(sw)}  reading`);
  for (const x of r.rows) {
    const tail = x.error ? `  [error: ${x.error}]` : x.note ? `  (${x.note})` : '';
    out.push(`  ${x.label.padEnd(lw)}  ${STATUS_TEXT[x.status].padEnd(sw)}  ${x.reading}${tail}`);
  }
  return out.join('\n');
}
