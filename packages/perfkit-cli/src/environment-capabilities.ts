/**
 * The capability table for `perf.environment()`: for each option (and value, where it matters) on each target kind, the strongest
 * thing perfkit-cli does: `set` (then read back), `check` (and enforce), `checklist` (a printed manual step) or `unsupported`.
 * Single source of truth. The start-of-run plan, `perfkit-cli env plan`, the report outcomes, the doctor matrix, the README table
 * and the TSDoc lines in environment.ts are all derived from it (see environment-capabilities.test.ts). Pure; no I/O.
 */
import type { EnvironmentConfig } from './environment.ts';
import type { EnvResult } from './env-run.ts';
import { DEFAULT_COOLDOWN_TIMEOUT_MS, type CooldownRecord } from './core/metrics/lab/state.ts';

export type EnvTargetKind = 'android-device' | 'android-emulator' | 'ios-device' | 'ios-simulator';
export const TARGET_KINDS: readonly EnvTargetKind[] = ['android-device', 'android-emulator', 'ios-device', 'ios-simulator'];
export const TARGET_LABEL: Record<EnvTargetKind, string> = { 'android-device': 'Android device', 'android-emulator': 'Android emulator', 'ios-device': 'iPhone', 'ios-simulator': 'iOS simulator' };

export type EnvAction = 'set' | 'check' | 'checklist' | 'unsupported';
/** Who does it: adb or devicectl from the Mac, or the app itself (lab mode). Doctor shows app-set options as `in-app`. */
export type EnvVia = 'adb' | 'devicectl' | 'app';
export type Cell = { action: EnvAction; via?: EnvVia; /** Set/check: how it happens. Checklist/unsupported: what the user does or why nothing can. */ how: string };

/** One row per option, and per value when the value changes what is possible. */
export type CapId = 'network:online' | 'network:offline' | 'network:airplane' | 'lowPower' | 'screen' | 'doNotDisturb:on' | 'doNotDisturb:off' | 'cooldown' | 'otherApps' | 'install:keep' | 'install:clear-data' | 'install:fresh';
export type PlanOption = 'network' | 'lowPower' | 'screen' | 'doNotDisturb' | 'cooldown' | 'otherApps' | 'install';
/** Options shown in a plan, in this order. `apk`, `app` and `enforce` are parameters, not state. */
export const PLAN_OPTIONS: readonly PlanOption[] = ['network', 'lowPower', 'screen', 'doNotDisturb', 'cooldown', 'otherApps', 'install'];

const adb = (how: string): Cell => ({ action: 'set', via: 'adb', how });
const app = (action: 'set' | 'check', how: string): Cell => ({ action, via: 'app', how });
const by = (how: string): Cell => ({ action: 'checklist', how });
const no = (how: string): Cell => ({ action: 'unsupported', how });
const same = (c: Cell): Record<EnvTargetKind, Cell> => ({ 'android-device': c, 'android-emulator': c, 'ios-device': c, 'ios-simulator': c });

const SIM_NET = 'a simulator shares the Mac network, there is nothing to set or read';
const NOT_CHECKABLE = 'not checkable: the lab stream needs the network, so the phone must stay online while measuring';
const SIM_NO_REINSTALL = 'perfkit-cli does not reinstall onto simulators';
const FOCUS = 'an app cannot read Focus without a user prompt, so it is not checked';

export const CAPABILITIES: Record<CapId, Record<EnvTargetKind, Cell>> = {
  'network:online': {
    'android-device': adb('adb: airplane off, Wi-Fi and mobile data on'),
    'android-emulator': adb('adb: airplane off, Wi-Fi and mobile data on'),
    'ios-device': app('check', "read from the app's network path; connect to Wi-Fi or cellular and turn Airplane Mode off if it fails"),
    'ios-simulator': no(SIM_NET),
  },
  'network:offline': {
    'android-device': adb('adb: airplane off, Wi-Fi and mobile data off'),
    'android-emulator': adb('adb: airplane off, Wi-Fi and mobile data off'),
    'ios-device': by(`turn Wi-Fi and cellular off (Settings > Wi-Fi, Settings > Cellular); ${NOT_CHECKABLE}`),
    'ios-simulator': no(SIM_NET),
  },
  'network:airplane': {
    'android-device': adb('adb: airplane mode on'),
    'android-emulator': adb('adb: airplane mode on'),
    'ios-device': by(`turn Airplane Mode on (Control Center); ${NOT_CHECKABLE}`),
    'ios-simulator': no(SIM_NET),
  },
  lowPower: {
    'android-device': adb('adb: battery saver off'),
    'android-emulator': adb('adb: battery saver off'),
    'ios-device': app('check', 'read from the app; turn it off in Settings > Battery (no app or Mac control)'),
    'ios-simulator': no('simulators have no Low Power Mode'),
  },
  screen: {
    'android-device': adb('adb: stay on while plugged in (USB), screen woken'),
    'android-emulator': adb('adb: stay on while plugged in (USB), screen woken'),
    'ios-device': app('set', 'the app disables its idle timer, read back; the app resets it when it exits'),
    'ios-simulator': no('simulators have no auto-lock to hold off'),
  },
  'doNotDisturb:on': {
    'android-device': adb('adb: Do Not Disturb on (priority only)'),
    'android-emulator': adb('adb: Do Not Disturb on (priority only)'),
    'ios-device': by(`turn it on (Control Center > Focus); ${FOCUS}`),
    'ios-simulator': no('simulators have no Do Not Disturb'),
  },
  'doNotDisturb:off': {
    'android-device': adb('adb: Do Not Disturb off'),
    'android-emulator': adb('adb: Do Not Disturb off'),
    'ios-device': by(`turn it off (Control Center > Focus); ${FOCUS}`),
    'ios-simulator': no('simulators have no Do Not Disturb'),
  },
  cooldown: {
    'android-device': app('set', "the app's PowerManager thermal status (API 29+): waits for none before each run; on an older device it warns and does not wait"),
    'android-emulator': app('set', "the app's PowerManager thermal status (API 29+): waits for none before each run; on an older device it warns and does not wait"),
    'ios-device': app('set', "the app's thermal state: waits for nominal before each run"),
    'ios-simulator': no('simulators have no thermal state to wait on'),
  },
  otherApps: {
    'android-device': adb('adb: force-stop third-party apps except the app under test'),
    'android-emulator': adb('adb: force-stop third-party apps except the app under test'),
    'ios-device': { action: 'set', via: 'devicectl', how: 'devicectl: terminate other running apps' },
    'ios-simulator': no('perfkit-cli does not close apps on simulators'),
  },
  'install:keep': same({ action: 'set', how: 'leaves the installed app and its data as they are' }),
  'install:clear-data': {
    'android-device': adb('adb: pm clear'),
    'android-emulator': adb('adb: pm clear'),
    'ios-device': { action: 'set', via: 'devicectl', how: 'devicectl: uninstall, then install the built .app (resets developer-profile trust on the phone)' },
    'ios-simulator': no(SIM_NO_REINSTALL),
  },
  'install:fresh': {
    'android-device': adb('adb: uninstall, then install the apk'),
    'android-emulator': adb('adb: uninstall, then install the apk'),
    'ios-device': { action: 'set', via: 'devicectl', how: 'devicectl: uninstall, then install the built .app' },
    'ios-simulator': no(SIM_NO_REINSTALL),
  },
};

/** The capability id an option value maps to; undefined for a value the table has no row for. */
export function capabilityOf(option: PlanOption, value: unknown): CapId | undefined {
  switch (option) {
    case 'network':
      return value === 'online' || value === 'offline' || value === 'airplane' ? `network:${value}` : undefined;
    case 'doNotDisturb':
      return typeof value === 'boolean' ? (value ? 'doNotDisturb:on' : 'doNotDisturb:off') : undefined;
    case 'install':
      return value === 'keep' || value === 'clear-data' || value === 'fresh' ? `install:${value}` : undefined;
    default:
      return option;
  }
}

/** `{ platform, kind }` of a run target -> the table column; undefined when the kind is unknown. */
export function targetKindOf(t: { platform?: string; kind?: string } | undefined): EnvTargetKind | undefined {
  if (t?.platform === 'android') return t.kind === 'emulator' ? 'android-emulator' : 'android-device';
  if (t?.platform === 'ios') return t.kind === 'simulator' ? 'ios-simulator' : 'ios-device';
  return undefined;
}

/** What `install` does when it is not declared: Android clears data, an iPhone keeps the app (clear-data would reset developer trust). A simulator ignores install. */
export const defaultInstall = (kind: EnvTargetKind): 'keep' | 'clear-data' => (kind === 'ios-device' ? 'keep' : 'clear-data');

export type PlanLine = {
  option: PlanOption;
  /** The declared value as text: `off`, `online`, `on`, `closed`, `≤120s`. */
  value: string;
  capability: CapId;
  action: EnvAction;
  via?: EnvVia;
  how: string;
  /** Not declared, but applied anyway (the `install` default). */
  implicit?: boolean;
};

const valueText = (option: PlanOption, v: unknown): string => {
  if (option === 'doNotDisturb') return v ? 'on' : 'off';
  if (option === 'cooldown') return `≤${Math.round(((v as { timeoutMs?: number } | undefined)?.timeoutMs ?? DEFAULT_COOLDOWN_TIMEOUT_MS) / 1000)}s`;
  return String(v);
};

/**
 * One line per declared option for a target kind (plus the implicit `install` default where it applies). Never drops an
 * option: what the target cannot do is an `unsupported` line.
 */
export function planEnvironment(cfg: EnvironmentConfig, kind: EnvTargetKind): PlanLine[] {
  const lines: PlanLine[] = [];
  for (const option of PLAN_OPTIONS) {
    let v: unknown = cfg[option];
    let implicit = false;
    if (v === undefined && option === 'install' && kind !== 'ios-simulator') {
      v = defaultInstall(kind);
      implicit = true;
    }
    if (v === undefined) continue;
    const capability = capabilityOf(option, v);
    if (!capability) continue;
    const cell = CAPABILITIES[capability][kind];
    lines.push({ option, value: valueText(option, v) + (implicit ? ' (default)' : ''), capability, action: cell.action, ...(cell.via ? { via: cell.via } : {}), how: cell.how, ...(implicit ? { implicit } : {}) });
  }
  return lines;
}

/** Short, one-line notes for the printed plan (the full `how` stays in the report and docs). */
const SHORT: Partial<Record<CapId, string>> = {
  'network:online': 'Wi-Fi and mobile data on',
  'network:offline': 'Wi-Fi and mobile data off',
  'network:airplane': 'airplane mode on',
  lowPower: 'battery saver off',
  screen: 'stays awake while plugged in',
  'doNotDisturb:on': 'Do Not Disturb on',
  'doNotDisturb:off': 'Do Not Disturb off',
  cooldown: 'waits for the thermal state to settle before each run',
  otherApps: 'closes other apps',
  'install:keep': 'keeps the installed app and its data',
  'install:clear-data': 'clears app data',
  'install:fresh': 'reinstalls the app',
};

/** The one-line note of a plan row: the short table note for set/check, the first clause of `how` for what the user does or why not. */
export function shortNote(l: PlanLine): string {
  if (l.action === 'set' || l.action === 'check') return SHORT[l.capability] ?? l.how.split(/[;(:]/)[0].trim();
  const first = l.how.split(';')[0].trim();
  return first.length > 60 ? `${first.slice(0, 57)}...` : first;
}

const ACTION_COLOR: Record<EnvAction, string> = { set: '32', check: '32', checklist: '33', unsupported: '31' };

/**
 * The plan as printed at the start of a run and by `perfkit-cli env plan`: a title, then one aligned row per option
 * (setting, value, status, short note). Colour only when asked for.
 */
export function renderPlan(lines: PlanLine[], kind: EnvTargetKind, color = false): string {
  if (!lines.length) return `Environment (${TARGET_LABEL[kind]}): nothing declared`;
  const c = (code: string, t: string) => (color ? `\x1b[${code}m${t}\x1b[0m` : t);
  const w = (f: (l: PlanLine) => string) => Math.max(...lines.map((l) => f(l).length));
  const [wo, wv, wa] = [w((l) => l.option), w((l) => l.value), w((l) => l.action)];
  return [c('1', `Environment (${TARGET_LABEL[kind]})`), ...lines.map((l) => `  ${l.option.padEnd(wo)}  ${l.value.padEnd(wv)}  ${c(ACTION_COLOR[l.action], l.action.padEnd(wa))}  ${c('2', shortNote(l))}`)].join('\n');
}

/** The unsupported lines as `enforce` problems: they warn, and fail under `enforce: 'fail'`. */
export function unsupportedProblems(lines: PlanLine[], kind: EnvTargetKind): string[] {
  return lines.filter((l) => l.action === 'unsupported').map((l) => `${l.option} ${l.value}: unsupported on ${TARGET_LABEL[kind]} (${l.how})`);
}

// ---------------------------------------------------------------- outcomes

/** What the report shows per option. `set failed` and `skipped` are the two ways a set or check can go wrong without a verdict on the device state. */
export type EnvOutcomeName = 'set' | 'already set' | 'set failed' | 'checked ok' | 'checked failed' | 'checklist' | 'unsupported' | 'skipped';

type RawStatus = 'applied' | 'already-set' | 'failed' | 'skipped';
/** A raw apply/read-back status + the planned action -> the outcome name. */
export function outcomeFor(action: EnvAction, status: RawStatus): EnvOutcomeName {
  if (action === 'checklist') return 'checklist';
  if (action === 'unsupported') return 'unsupported';
  if (status === 'skipped') return 'skipped';
  if (action === 'check') return status === 'failed' ? 'checked failed' : 'checked ok';
  return status === 'applied' ? 'set' : status === 'already-set' ? 'already set' : 'set failed';
}

/** Outcomes recorded before 3.7 carry only `status`: name them as well as that allows. */
export function legacyOutcome(status: string): string {
  return status === 'applied' ? 'set' : status === 'already-set' ? 'already set' : status;
}

/** Outcomes that count as a problem for `enforce`. */
export const isProblem = (o: string): boolean => o === 'checked failed' || o === 'set failed' || o === 'skipped' || o === 'unsupported' || o === 'failed';

/** One declared option's outcome as recorded in `deviceMeta.environment.options`. */
export type OptionOutcome = { option: string; value: string; action: EnvAction; outcome: EnvOutcomeName; how: string; before?: string; after?: string; error?: string; note?: string; implicit?: boolean };

const COOLDOWN_RAW: Record<CooldownRecord['outcome'], RawStatus> = { 'nominal-at-start': 'already-set', cooled: 'applied', 'timed-out': 'failed', unreadable: 'failed' };

/**
 * The plan joined with what happened: one outcome per plan line, so no declared option disappears from the report. A set or check
 * with no result (the run stopped first, or the app never answered) is `skipped`.
 */
export function buildOutcomes(plan: PlanLine[], results: EnvResult[], cooldown?: CooldownRecord): OptionOutcome[] {
  return plan.map((l): OptionOutcome => {
    const base = { option: l.option, value: l.value, action: l.action, how: l.how, ...(l.implicit ? { implicit: true } : {}) };
    if (l.action === 'unsupported') return { ...base, outcome: 'unsupported', note: l.how };
    if (l.action === 'checklist') return { ...base, outcome: 'checklist', note: l.how };
    if (l.option === 'cooldown') {
      if (!cooldown) return { ...base, outcome: 'skipped', error: 'the cooldown did not run' };
      const raw = COOLDOWN_RAW[cooldown.outcome];
      return { ...base, outcome: outcomeFor(l.action, raw), before: cooldown.startState, after: cooldown.endState, ...(raw === 'failed' ? { error: cooldown.outcome === 'timed-out' ? `still ${cooldown.endState} after ${Math.round(cooldown.waitedMs / 1000)} s` : 'the thermal state could not be read from the app' } : {}) };
    }
    const r = results.find((x) => x.option === l.option);
    // `keep` has nothing to apply, so a platform may run no step for it: it still holds
    if (!r && l.capability === 'install:keep') return { ...base, outcome: 'already set', note: l.how };
    if (!r) return { ...base, outcome: 'skipped', error: 'not run: the run stopped or the app sent no state before it was applied' };
    return { ...base, outcome: outcomeFor(l.action, r.status), before: r.before, ...(r.after !== undefined ? { after: r.after } : {}), ...(r.error ? { error: r.error } : {}), ...(r.note ? { note: r.note } : {}) };
  });
}

// ---------------------------------------------------------------- docs

const ACTION_ORDER: EnvAction[] = ['set', 'check', 'checklist', 'unsupported'];

/** `set on Android; check on iPhone; unsupported on iOS simulator` for one capability row. */
export function summarize(id: CapId): string {
  const cells = CAPABILITIES[id];
  const parts: string[] = [];
  for (const a of ACTION_ORDER) {
    const ks = TARGET_KINDS.filter((k) => cells[k].action === a);
    if (!ks.length) continue;
    const names = ks.includes('android-device') && ks.includes('android-emulator') ? ['Android', ...ks.filter((k) => !k.startsWith('android')).map((k) => TARGET_LABEL[k])] : ks.map((k) => TARGET_LABEL[k]);
    parts.push(`${a} on ${names.join(', ')}`);
  }
  return parts.join('; ');
}

/** Capability ids per config option, in table order. */
export const capsOfOption = (option: PlanOption): CapId[] => (Object.keys(CAPABILITIES) as CapId[]).filter((id) => id.split(':')[0] === option);

const valueLabel = (id: CapId): string => {
  const v = id.split(':')[1];
  return v === undefined ? '' : id.startsWith('doNotDisturb') ? (v === 'on' ? 'true' : 'false') : `'${v}'`;
};

/** The generated TSDoc lines for an option, each starting with ` * ▸ `. */
export function tsdocLines(option: PlanOption): string[] {
  return capsOfOption(option).map((id) => ` * ▸ ${valueLabel(id) ? `${valueLabel(id)}: ` : ''}${summarize(id)}`);
}

/** The README table (markdown), one row per capability and target column. */
export function readmeTable(): string {
  const head = `| Option | ${TARGET_KINDS.map((k) => TARGET_LABEL[k]).join(' | ')} |\n|---|${TARGET_KINDS.map(() => '---').join('|')}|`;
  const rows = (Object.keys(CAPABILITIES) as CapId[]).map((id) => {
    const [opt, val] = id.split(':');
    const name = opt === 'doNotDisturb' ? `doNotDisturb: ${val === 'on' ? 'true' : 'false'}` : val ? `${opt}: '${val}'` : opt;
    return `| \`${name}\` | ${TARGET_KINDS.map((k) => `${CAPABILITIES[id][k].action}${CAPABILITIES[id][k].via ? ` (${CAPABILITIES[id][k].via})` : ''}`).join(' | ')} |`;
  });
  return `${head}\n${rows.join('\n')}`;
}
