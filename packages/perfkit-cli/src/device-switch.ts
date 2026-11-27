import { deviceMatches, type ListedDevice } from './device.ts';
import { findMobileCalls } from './e2e-config.ts';

/**
 * `perf.device(name)` switches the device by running the tests that name it in their own `e2e run`, against a derived copy of the
 * e2e config whose `mobile({ device })` is that device. The e2e runner binds one device per worker when it starts (and has no env,
 * flag or hook to change it), so the device can only differ per invocation, hence per file: every test of a file must resolve to the
 * same device. Pure half (grouping, config rewrite, device lookup) plus `runByDevice`, whose e2e and filesystem calls are injected.
 */

export type DeviceTest = { title: string; file?: string; device?: string };
export type DeviceGroup = { /** undefined: the config's own device. */ device?: string; files: string[] };

const key = (d: string | undefined) => (d === undefined ? '' : d.trim().replace(/\s+/g, ' ').toLowerCase());

/**
 * Selected tests grouped by the device they need, the config's own first. Throws when one file's tests resolve to different
 * devices (a test without `perf.device` counts as the config device).
 */
export function groupByDevice(tests: readonly DeviceTest[]): DeviceGroup[] {
  const perFile = new Map<string, Map<string, { device?: string; titles: string[] }>>();
  for (const t of tests) {
    const file = t.file ?? '<unknown>';
    const devices = perFile.get(file) ?? new Map();
    perFile.set(file, devices);
    const k = key(t.device);
    devices.set(k, { device: devices.get(k)?.device ?? t.device, titles: [...(devices.get(k)?.titles ?? []), t.title] });
  }
  const groups = new Map<string, DeviceGroup>();
  for (const [file, devices] of perFile) {
    if (devices.size > 1) {
      const lines = [...devices.values()].map((d) => `  - ${d.device ? `perf.device('${d.device}')` : 'the e2e config device'}: ${d.titles.join(', ')}`);
      throw new Error(`${file}: perf.device must be the same for every test in a file, because each device is its own e2e run, but this file has:\n${lines.join('\n')}\nMove the tests that need another device into their own *.perf.ts file.`);
    }
    const [{ device }] = [...devices.values()];
    const g = groups.get(key(device)) ?? { device: device?.trim(), files: [] };
    g.files.push(file);
    groups.set(key(device), g);
  }
  return [...groups.values()].sort((a, b) => Number(a.device !== undefined) - Number(b.device !== undefined));
}

/** The booted/bootable device `name` refers to (name, adb serial or UDID; exact), else undefined. */
export function findDevice(list: readonly ListedDevice[], name: string): ListedDevice | undefined {
  const n = name.trim().toLowerCase();
  return list.find((d) => deviceMatches(name, d.value) || (d.name !== undefined && deviceMatches(name, d.name)) || d.value.toLowerCase() === n || d.id?.toLowerCase() === n);
}

/** End index (exclusive) of the expression starting at `from`, up to a top-level `,` or the closing `}`; skips strings and nesting. */
function expressionEnd(text: string, from: number, stopAtComma = true): number {
  let depth = 0;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (c === '"' || c === "'" || c === '`') {
      for (i++; i < text.length && text[i] !== c; i++) if (text[i] === '\\') i++;
    } else if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') {
      if (!depth) return i;
      depth--;
    } else if (c === ',' && !depth && stopAtComma) return i;
  }
  return text.length;
}

const lit = (s: string) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

/**
 * `text` (an e2e.config.ts) with the `device` of every `mobile({ platform })` of that platform set to `device`: an existing value
 * (literal, `process.env.X ?? '…'`, a list, any expression) is replaced, a missing key is added. undefined when the config has no
 * such `mobile()` call, which means the override cannot be applied.
 */
export function overrideDevice(text: string, platform: 'ios' | 'android', device: string): string | undefined {
  const spans: { open: number; close: number }[] = [];
  for (const m of text.matchAll(/\bmobile\s*\(\s*\{/g)) {
    const open = m.index + m[0].length - 1;
    const close = expressionEnd(text, open + 1, false);
    if (new RegExp(`\\bplatform\\s*:\\s*(["'])${platform}\\1`).test(text.slice(open, close))) spans.push({ open, close });
  }
  if (!spans.length) return undefined;
  let out = text;
  for (const { open, close } of spans.reverse()) {
    const body = out.slice(open + 1, close);
    const prop = /(^|[\s,{])device\s*(:|(?=[,}\n]|$))/.exec(body);
    if (prop) {
      const start = open + 1 + prop.index + prop[1].length;
      const valueFrom = open + 1 + prop.index + prop[0].length;
      out = out.slice(0, start) + `device: ${lit(device)}` + out.slice(prop[2] === ':' ? expressionEnd(out, valueFrom) : valueFrom);
    } else {
      out = out.slice(0, open + 1) + ` device: ${lit(device)},` + out.slice(open + 1);
    }
  }
  return out;
}

/** Names of the targets (`name: '…'` of the object enclosing the `mobile()` call) driving `platform`. */
export function targetsOf(text: string, platform: 'ios' | 'android'): string[] {
  const names: string[] = [];
  for (const m of text.matchAll(/\bmobile\s*\(\s*\{/g)) {
    const open = m.index + m[0].length - 1;
    const close = expressionEnd(text, open + 1, false);
    if (!new RegExp(`\\bplatform\\s*:\\s*(["'])${platform}\\1`).test(text.slice(open, close))) continue;
    // the nearest enclosing `{` that is not the mobile() argument itself, read up to its own end
    let depth = 0;
    for (let i = m.index - 1; i >= 0; i--) {
      if (text[i] === '}') depth++;
      else if (text[i] === '{' && depth-- === 0) {
        const n = /\bname\s*:\s*(["'`])([^"'`$]+)\1/.exec(text.slice(i, expressionEnd(text, i + 1, false)))?.[2];
        if (n) names.push(n);
        break;
      }
    }
  }
  return [...new Set(names)];
}

/** `--target a,b` / `--target a --target b` / `--target=a` values in `e2e run` arguments. */
export function targetsInArgs(args: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--target' && args[i + 1]) out.push(...args[++i].split(','));
    else if (args[i].startsWith('--target=')) out.push(...args[i].slice(9).split(','));
  }
  return out.map((s) => s.trim()).filter(Boolean);
}

/** `args` without `--config` and `--target` (and their values): the caller adds its own. */
export function withoutConfigAndTarget(args: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--config' || a === '--target') i++;
    else if (!a.startsWith('--config=') && !a.startsWith('--target=')) out.push(a);
  }
  return out;
}

export type SwitchDeps = {
  root: string;
  /** `perfkit-cli run`'s arguments minus the contract files (selection flags and run flags only). */
  args: string[];
  /** The `--config` the user passed, else the project's e2e.config.ts (absolute). */
  configPath: string;
  readConfig: (path: string) => string;
  writeConfig: (path: string, text: string) => void;
  removeConfig: (path: string) => void;
  listDevices: () => Promise<ListedDevice[]>;
  /** Runs `e2e run <argv>` and returns its exit status. */
  runE2e: (argv: string[]) => number | Promise<number>;
  /** File names in a directory, to remove derived configs a killed run left behind. */
  listDir?: (dir: string) => string[];
  /** True once the run was cancelled (Ctrl-C, SIGTERM): the remaining devices are skipped. */
  cancelled?: () => boolean;
  /** Ends agent-device's daemon so the next device starts clean. */
  stop: () => void;
  log?: (msg: string) => void;
};

/** Uses the platform of a listed device, or throws a message naming what is available. */
export function resolveGroupDevice(list: readonly ListedDevice[], name: string): ListedDevice {
  const hit = findDevice(list, name);
  if (hit) return hit;
  const have = list.map((d) => d.label).join(', ') || 'none found';
  const serial = /^emulator-\d+$/i.test(name.trim())
    ? ` ${name.trim()} is the serial adb gives an emulator only while it runs; name the emulator by its AVD name instead (e.g. Pixel_10_Pro), which e2e boots when it is shut down.`
    : '';
  throw new Error(`perf.device('${name}'): no such device (exact name, adb serial or UDID; a shut-down simulator/emulator is booted by e2e).${serial} Available: ${have}`);
}

/** The derived config of the i-th `perf.device` run. It sits beside e2e.config.ts because e2e resolves `tests` and the rest from the config's directory. */
export const derivedConfigName = (i: number) => `e2e.perf-device-${i}.config.ts`;
export const DERIVED_CONFIG_GLOB = 'e2e.perf-device-*.config.ts';
export const isDerivedConfig = (name: string) => /^e2e\.perf-device-\d+\.config\.ts$/.test(name);

/**
 * Runs each group in its own `e2e run`: the config device group as it is, every `perf.device` group against a derived config
 * (written beside the original so its imports resolve, removed afterwards). Every named device is checked before any run starts.
 * Returns the worst exit status. Runs do not stop at a failing group.
 */
export async function runByDevice(groups: readonly DeviceGroup[], deps: SwitchDeps, derivedName = derivedConfigName): Promise<number> {
  const baseText = deps.readConfig(deps.configPath);
  const dir = deps.configPath.slice(0, Math.max(deps.configPath.lastIndexOf('/'), 0));
  // a run that was killed before its cleanup leaves its derived config behind: remove any before writing new ones
  for (const stale of deps.listDir?.(dir).filter(isDerivedConfig) ?? []) deps.removeConfig(`${dir}/${stale}`);
  const plans = [] as { group: DeviceGroup; argv: string[]; config?: string; text?: string }[];
  const userTargets = targetsInArgs(deps.args);
  const rest = withoutConfigAndTarget(deps.args);
  let n = 0;
  const list = groups.some((g) => g.device) ? await deps.listDevices() : [];
  for (const g of groups) {
    const files = g.files.map((f) => `performance/${f}`);
    if (!g.device) {
      plans.push({ group: g, argv: [...files, ...rest, ...(deps.configPath ? ['--config', deps.configPath] : []), ...(userTargets.length ? ['--target', userTargets.join(',')] : [])] });
      continue;
    }
    const hit = resolveGroupDevice(list, g.device);
    // e2e's engine finds a phone by name only, so a UDID/id given to perf.device becomes the phone's name; simulators and emulators keep it (a UDID tells same-named simulators apart)
    const text = overrideDevice(baseText, hit.platform, hit.kind === 'device' ? hit.value : g.device);
    if (text === undefined) throw new Error(`perf.device('${g.device}') is a ${hit.platform} device, but ${deps.configPath} has no mobile({ platform: '${hit.platform}' }) target to run it on.`);
    const targets = targetsOf(baseText, hit.platform).filter((t) => !userTargets.length || userTargets.includes(t));
    if (!targets.length && userTargets.length) throw new Error(`perf.device('${g.device}') is a ${hit.platform} device, but none of --target ${userTargets.join(',')} drives ${hit.platform}.`);
    const config = `${dir}/${derivedName(n++)}`;
    plans.push({ group: g, config, text, argv: [...files, ...rest, '--config', config, ...(targets.length ? ['--target', targets.join(',')] : [])] });
  }
  let status = 0;
  for (const p of plans) {
    if (deps.cancelled?.()) break; // Ctrl-C / SIGTERM: no further device runs
    deps.log?.(`perfkit-cli run: ${p.group.device ? `device '${p.group.device}'` : 'config device'}: ${p.group.files.join(', ')}`);
    try {
      if (p.config && p.text !== undefined) deps.writeConfig(p.config, p.text);
      status = Math.max(status, await deps.runE2e(p.argv));
    } finally {
      if (p.config) deps.removeConfig(p.config);
      deps.stop();
    }
  }
  return status;
}
