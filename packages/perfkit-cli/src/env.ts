/**
 * Android device-environment lifecycle, pure half: for each option, the plan (wanted state + snapshot -> adb steps),
 * the verify check (read-back -> error or null) and the restore plan (snapshot -> adb steps). No I/O here; env-run.ts runs it.
 * Commands were verified on real devices. Reads reuse ANDROID_PROBES / parseSetting / parseWakefulness.
 */
import { parseSetting, parseWakefulness, type Probes } from './doctor.ts';

export type EnvWanted = {
  network?: 'online' | 'offline' | 'airplane';
  lowPower?: 'off';
  screen?: 'awake';
  doNotDisturb?: boolean;
  otherApps?: 'closed';
  install?: 'keep' | 'clear-data' | 'fresh';
  /** The app under test: never force-stopped, target of `install`. */
  appId?: string;
  /** APK for `install: 'fresh'`. */
  apk?: string;
};

export type EnvOption = 'network' | 'lowPower' | 'screen' | 'doNotDisturb' | 'otherApps' | 'install';
export const ENV_OPTIONS: EnvOption[] = ['network', 'lowPower', 'screen', 'doNotDisturb', 'otherApps', 'install'];

/** One adb invocation, without the leading `-s <serial>`. `shell` steps run on the device; `host` steps (install) run adb on the host. */
export type Step = { args: string[]; label?: string };
const sh = (cmd: string): Step => ({ args: ['shell', cmd] });

/** Keys read from the device (ANDROID_PROBES names, plus the two this feature adds). */
export const SETTING_KEYS = ['wifi_on', 'mobile_data', 'airplane_mode_on', 'low_power', 'low_power_sticky', 'zen_mode', 'stay_on_while_plugged_in'] as const;
export type SettingKey = (typeof SETTING_KEYS)[number];
/** Reads beyond ANDROID_PROBES. */
export const EXTRA_PROBES: Record<string, string> = { low_power_sticky: 'settings get global low_power_sticky' };

/** Everything the plan and verify need, as read from the device. `undefined` = key absent (`null`). */
export type Snapshot = {
  settings: Partial<Record<SettingKey, string | undefined>>;
  wakefulness?: string;
  packages: string[];
  /** Reads that failed, by key: an option needing one is skipped (we will not change what we cannot put back). */
  errors: Record<string, string>;
};

export function parsePackageNames(out: string): string[] {
  return out.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('package:')).map((l) => l.slice(8)).sort();
}

/** Probe outputs -> Snapshot. A failed read becomes an entry in `errors`, never a throw. */
export function snapshotFromProbes(p: Probes): Snapshot {
  const snap: Snapshot = { settings: {}, packages: [], errors: {} };
  for (const k of SETTING_KEYS) {
    const pr = p[k];
    if (!pr?.ok) snap.errors[k] = pr ? pr.error : 'not read';
    else
      try {
        snap.settings[k] = parseSetting(pr.out);
      } catch (e) {
        snap.errors[k] = (e as Error).message;
      }
  }
  const pw = p.power;
  if (!pw?.ok) snap.errors.power = pw ? pw.error : 'not read';
  else
    try {
      snap.wakefulness = parseWakefulness(pw.out);
    } catch (e) {
      snap.errors.power = (e as Error).message;
    }
  const pk = p.packages;
  if (pk?.ok) snap.packages = parsePackageNames(pk.out);
  else snap.errors.packages = pk ? pk.error : 'not read';
  return snap;
}

/** Settings each option reads, so a failed read skips just that option. */
const NEEDS: Record<EnvOption, string[]> = {
  network: ['wifi_on', 'mobile_data', 'airplane_mode_on'],
  lowPower: ['low_power', 'low_power_sticky'],
  screen: ['stay_on_while_plugged_in', 'power'],
  doNotDisturb: ['zen_mode'],
  otherApps: ['packages'],
  install: [],
};

export type OptionPlan =
  | { kind: 'skip'; reason: string }
  | { kind: 'already-set'; restorable: boolean }
  | { kind: 'apply'; steps: Step[] };

export const TEST_TOOLING = /^com\.callstack\.agentdevice(\.|$)/;

/** Packages to stop: all third-party apps except the app under test and test tooling. */
export function packagesToStop(snap: Snapshot, appId?: string): string[] {
  return snap.packages.filter((p) => p !== appId && !TEST_TOOLING.test(p));
}

const bool = (v: string | undefined) => (v === '1' ? 'enabled' : 'disabled');

/** The pure plan: one option's wanted state + the snapshot -> what to run. */
export function planOption(opt: EnvOption, w: EnvWanted, s: Snapshot): OptionPlan {
  for (const k of NEEDS[opt]) if (s.errors[k]) return { kind: 'skip', reason: `could not read ${k}: ${s.errors[k]}` };
  const v = s.settings;
  switch (opt) {
    case 'network': {
      const want = w.network!;
      const target = { wifi: want === 'online' ? '1' : '0', data: want === 'online' ? '1' : '0', airplane: want === 'airplane' ? '1' : '0' };
      const have = want === 'airplane' ? v.airplane_mode_on === '1' : v.wifi_on === target.wifi && v.mobile_data === target.data && v.airplane_mode_on === '0';
      if (have) return { kind: 'already-set', restorable: true };
      if (want === 'airplane') return { kind: 'apply', steps: [sh('cmd connectivity airplane-mode enable')] };
      return { kind: 'apply', steps: [sh('cmd connectivity airplane-mode disable'), sh(`cmd wifi set-wifi-enabled ${bool(target.wifi)}`), sh(`svc data ${want === 'online' ? 'enable' : 'disable'}`)] };
    }
    case 'lowPower':
      if (v.low_power === '0' && (v.low_power_sticky === '0' || v.low_power_sticky === undefined)) return { kind: 'already-set', restorable: true };
      return { kind: 'apply', steps: [sh('settings put global low_power 0'), sh('settings put global low_power_sticky 0')] };
    case 'screen':
      if (s.wakefulness === 'Awake' && v.stay_on_while_plugged_in === '2') return { kind: 'already-set', restorable: true };
      return { kind: 'apply', steps: [sh('svc power stayon usb'), sh('input keyevent KEYCODE_WAKEUP')] };
    case 'doNotDisturb': {
      const want = w.doNotDisturb ? '1' : '0';
      if (v.zen_mode === want) return { kind: 'already-set', restorable: true };
      return { kind: 'apply', steps: [sh(`cmd notification set_dnd ${w.doNotDisturb ? 'priority' : 'off'}`)] };
    }
    case 'otherApps': {
      const pkgs = packagesToStop(s, w.appId);
      return { kind: 'apply', steps: [...pkgs.map((p) => sh(`am force-stop ${p}`)), sh('am kill-all')] };
    }
    case 'install': {
      if (w.install === 'keep') return { kind: 'already-set', restorable: false };
      if (!w.appId) return { kind: 'skip', reason: 'install needs appId' };
      if (w.install === 'clear-data') return { kind: 'apply', steps: [sh(`pm clear ${w.appId}`)] };
      if (!w.apk) return { kind: 'skip', reason: "install 'fresh' needs apk" };
      const absent = !s.errors.packages && !s.packages.includes(w.appId); // `adb uninstall` exits non-zero when the app is not installed
      return { kind: 'apply', steps: [...(absent ? [] : [{ args: ['uninstall', w.appId] }]), { args: ['install', w.apk] }] };
    }
  }
}

/** Options requested in `w`, in apply order (network last-ish ordering is irrelevant to adb-over-USB). */
export function requestedOptions(w: EnvWanted): EnvOption[] {
  return ENV_OPTIONS.filter((o) => w[o] !== undefined);
}

/**
 * Verify an option from a fresh read (`after`) and the outputs of its steps. Returns an error message, or null when it took.
 * otherApps is best-effort: apps with auto-restarting services may come back, so that is reported by the executor, not failed.
 */
export function verifyOption(opt: EnvOption, w: EnvWanted, after: Snapshot, outputs: string[]): string | null {
  const v = after.settings;
  const bad = (k: string, got: unknown, want: string) => `${k} is ${got === undefined ? 'unset' : String(got)}, wanted ${want}`;
  const failedRead = NEEDS[opt].find((k) => after.errors[k]);
  if (failedRead) return `could not read back ${failedRead}: ${after.errors[failedRead]}`;
  switch (opt) {
    case 'network': {
      if (w.network === 'airplane') return v.airplane_mode_on === '1' ? null : bad('airplane_mode_on', v.airplane_mode_on, '1');
      const x = w.network === 'online' ? '1' : '0';
      if (v.airplane_mode_on !== '0') return bad('airplane_mode_on', v.airplane_mode_on, '0');
      if (v.wifi_on !== x) return bad('wifi_on', v.wifi_on, x);
      if (v.mobile_data !== x) return bad('mobile_data', v.mobile_data, x);
      return null;
    }
    case 'lowPower':
      if (v.low_power !== '0') return bad('low_power', v.low_power, '0');
      if (v.low_power_sticky !== '0' && v.low_power_sticky !== undefined) return bad('low_power_sticky', v.low_power_sticky, '0');
      return null;
    case 'screen':
      if (after.wakefulness !== 'Awake') return bad('mWakefulness', after.wakefulness, 'Awake');
      if (!(Number(v.stay_on_while_plugged_in) & 2)) return bad('stay_on_while_plugged_in', v.stay_on_while_plugged_in, 'a value with the USB bit (2)');
      return null;
    case 'doNotDisturb': {
      const want = w.doNotDisturb ? '1' : '0';
      return v.zen_mode === want ? null : bad('zen_mode', v.zen_mode, want);
    }
    case 'otherApps':
      return null;
    case 'install': {
      if (w.install === 'clear-data') return /Success/.test(outputs[0] ?? '') ? null : `pm clear said '${(outputs[0] ?? '').trim().slice(0, 80)}'`;
      if (w.install === 'fresh') return after.packages.includes(w.appId!) ? null : `${w.appId} not installed after adb install`;
      return null;
    }
  }
}

/** What restore does for each option, from the snapshot. otherApps/install have nothing to put back. */
export function restoreSteps(opt: EnvOption, s: Snapshot): Step[] | { nothing: string } {
  const v = s.settings;
  switch (opt) {
    case 'network':
      // airplane last when it was on, first when it was off, so wifi/data writes are not swallowed by it.
      return v.airplane_mode_on === '1'
        ? [sh(`cmd wifi set-wifi-enabled ${bool(v.wifi_on)}`), sh(`svc data ${v.mobile_data === '1' ? 'enable' : 'disable'}`), sh('cmd connectivity airplane-mode enable')]
        : [sh('cmd connectivity airplane-mode disable'), sh(`cmd wifi set-wifi-enabled ${bool(v.wifi_on)}`), sh(`svc data ${v.mobile_data === '1' ? 'enable' : 'disable'}`)];
    case 'lowPower':
      return [sh(`settings ${v.low_power === undefined ? 'delete' : 'put'} global low_power${v.low_power === undefined ? '' : ` ${v.low_power}`}`), sh(`settings ${v.low_power_sticky === undefined ? 'delete' : 'put'} global low_power_sticky${v.low_power_sticky === undefined ? '' : ` ${v.low_power_sticky}`}`)];
    case 'screen':
      // `svc power stayon usb` overwrote the value: put the old one back by value. The screen stays awake (nothing to un-wake).
      return v.stay_on_while_plugged_in === undefined ? [sh('settings delete global stay_on_while_plugged_in')] : [sh(`settings put global stay_on_while_plugged_in ${v.stay_on_while_plugged_in}`)];
    case 'doNotDisturb':
      return [sh(`cmd notification set_dnd ${({ '0': 'off', '1': 'priority', '2': 'none', '3': 'alarms' } as Record<string, string>)[v.zen_mode ?? '0'] ?? 'off'}`)];
    case 'otherApps':
      return { nothing: 'stopped apps are not restarted' };
    case 'install':
      return { nothing: 'cleared data and reinstalls cannot be undone' };
  }
}

/** After restore: does a fresh read match the snapshot for this option? null = matches. */
export function verifyRestore(opt: EnvOption, snap: Snapshot, after: Snapshot): string | null {
  const keys: SettingKey[] = { network: ['wifi_on', 'mobile_data', 'airplane_mode_on'], lowPower: ['low_power', 'low_power_sticky'], screen: ['stay_on_while_plugged_in'], doNotDisturb: ['zen_mode'], otherApps: [], install: [] }[opt] as SettingKey[];
  for (const k of keys) if (snap.settings[k] !== after.settings[k]) return `${k} is ${after.settings[k] ?? 'unset'}, snapshot had ${snap.settings[k] ?? 'unset'}`;
  return null;
}

/** The value(s) of an option as a short string, for results and tables. */
export function describe(opt: EnvOption, s: Snapshot): string {
  const v = s.settings;
  const f = (k: SettingKey) => v[k] ?? 'unset';
  switch (opt) {
    case 'network': return `wifi=${f('wifi_on')} data=${f('mobile_data')} airplane=${f('airplane_mode_on')}`;
    case 'lowPower': return `low_power=${f('low_power')} sticky=${f('low_power_sticky')}`;
    case 'screen': return `stay_on=${f('stay_on_while_plugged_in')} ${s.wakefulness ?? '?'}`;
    case 'doNotDisturb': return `zen_mode=${f('zen_mode')}`;
    case 'otherApps': return `${s.packages.length} user apps`;
    case 'install': return '';
  }
}
