import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Reads and edits the e2e target's `mobile({ platform, device })` call in e2e.config.ts. The device belongs to the e2e target
 * (that is where e2e picks the device it drives), so perf reads it from there and `perfkit-cli init` writes it there. Textual,
 * like the rest of init: the config is TypeScript we must not rewrite, and only literal strings count.
 */

export type MobileCall = {
  platform?: 'ios' | 'android';
  /** The literal `device: '…'` value, when there is one. */
  device?: string;
  /** True when the object has a `device` key of any kind (a literal, a list, an expression). */
  hasDevice: boolean;
  /** Index just after the `platform: '…'` property (where `device` is inserted), or after `{`. */
  insertAt: number;
  /** Quote character used by the `platform` literal, else undefined. */
  quote?: string;
  /** True when the object literal spans several lines. */
  multiline: boolean;
  indent: string;
};

export const E2E_CONFIG_FILES = ['e2e.config.ts', 'e2e.config.mts'];

/** `workers: N` in e2e.config.ts (a plain top-level number), else undefined. */
export function configuredWorkers(root: string): number | undefined {
  const name = e2eConfigName(root);
  if (!name) return undefined;
  const m = /^\s*workers\s*:\s*(\d+)\s*,?\s*(?:\/\/.*)?$/m.exec(readFileSync(join(root, name), 'utf8'));
  return m ? Number(m[1]) : undefined;
}

export function e2eConfigName(root: string): string | undefined {
  return E2E_CONFIG_FILES.find((n) => existsSync(join(root, n)));
}

/**
 * Names of the e2e targets: the literal `name: '…'` of each object in `targets: [ … ]` (a name nested in an inner object, like
 * `app: { name }`, does not count). Textual, like the rest of this file; empty when `targets` is not a literal array.
 */
export function targetNames(text: string): string[] {
  const t = /\btargets\s*:\s*\[/.exec(text);
  if (!t) return [];
  const open = t.index + t[0].length - 1;
  const close = matching(text, open);
  if (close === -1) return [];
  const names: string[] = [];
  for (let i = open + 1; i < close; i++) {
    if (text[i] !== '{') continue;
    const end = matching(text, i);
    if (end === -1) break;
    let own = '';
    for (let j = i + 1; j < end; j++) {
      if (text[j] === '{' || text[j] === '(' || text[j] === '[') {
        const e = matching(text, j);
        if (e === -1) break;
        j = e;
      } else own += text[j];
    }
    const n = /\bname\s*:\s*(["'`])([^"'`$]+)\1/.exec(own)?.[2];
    if (n) names.push(n);
    i = end;
  }
  return names;
}

/** Index of the bracket closing the one at `open`, skipping strings and comments. */
function matching(text: string, open: number): number {
  const pair: Record<string, string> = { '(': ')', '{': '}', '[': ']' };
  const stack: string[] = [];
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (c === '"' || c === "'" || c === '`') {
      for (i++; i < text.length && text[i] !== c; i++) if (text[i] === '\\') i++;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
    } else if (c === '/' && text[i + 1] === '*') {
      i = text.indexOf('*/', i + 2);
      if (i === -1) return -1;
      i++;
    } else if (pair[c]) stack.push(pair[c]);
    else if (c === ')' || c === '}' || c === ']') {
      if (stack.pop() !== c) return -1;
      if (!stack.length) return i;
    }
  }
  return -1;
}

/** Every `mobile({ ... })` call whose argument is an object literal, in source order. */
export function findMobileCalls(text: string): MobileCall[] {
  const calls: MobileCall[] = [];
  for (const m of text.matchAll(/\bmobile\s*\(\s*\{/g)) {
    const open = m.index + m[0].length - 1;
    const close = matching(text, open);
    if (close === -1) continue;
    const body = text.slice(open + 1, close);
    const platform = /\bplatform\s*:\s*(["'])(ios|android)\1/.exec(body);
    // `device: 'name'`, or `device: process.env.VAR ?? 'name'` (the env value wins when set, so one config serves simulator and phone)
    const device = /\bdevice\s*:\s*(?:process\.env\.(\w+)\s*\?\?\s*)?(["'])((?:\\.|(?!\2)[^\\\n])*)\2/.exec(body);
    const envDevice = device?.[1] ? process.env[device[1]]?.trim() : undefined;
    const multiline = body.includes('\n');
    calls.push({
      platform: platform?.[2] as MobileCall['platform'],
      device: envDevice || device?.[3]?.replace(/\\(.)/g, '$1'),
      hasDevice: /\bdevice\s*:/.test(body) || /(^|[\s,{])device\s*[,}]/.test(body + '}'),
      insertAt: platform ? open + 1 + platform.index + platform[0].length : open + 1,
      quote: platform?.[1],
      multiline,
      indent: (/\n([ \t]+)\S/.exec(body) ?? [])[1] ?? '  ',
    });
  }
  return calls;
}

/** The env vars (`device: process.env.VAR ?? '…'`) that name a device in the config, with their current values when set. */
export function deviceEnvVars(text: string): { name: string; value: string }[] {
  const out: { name: string; value: string }[] = [];
  for (const m of text.matchAll(/\bmobile\s*\(\s*\{/g)) {
    const open = m.index + m[0].length - 1;
    const close = matching(text, open);
    const v = close === -1 ? undefined : /\bdevice\s*:\s*process\.env\.(\w+)/.exec(text.slice(open + 1, close))?.[1];
    const value = v ? process.env[v]?.trim() : undefined;
    if (v && value && !out.some((o) => o.name === v)) out.push({ name: v, value });
  }
  return out;
}

/** Literal device per platform from the config text (the first `mobile({...})` of each platform). */
export function configuredDevices(text: string): Partial<Record<'ios' | 'android', string>> {
  const out: Partial<Record<'ios' | 'android', string>> = {};
  for (const c of findMobileCalls(text)) if (c.platform && c.device !== undefined && out[c.platform] === undefined) out[c.platform] = c.device;
  return out;
}

/** `PERFKIT_DEVICE_OVERRIDE=<ios|android>:<device>`: the device a run uses instead of the config's (set by `perfkit-cli compare --device`, which also points the e2e config at it). */
export const DEVICE_OVERRIDE_ENV = 'PERFKIT_DEVICE_OVERRIDE';

export function readConfiguredDevices(root: string, env: NodeJS.ProcessEnv = process.env): Partial<Record<'ios' | 'android', string>> {
  const name = e2eConfigName(root);
  const devices = name ? configuredDevices(readFileSync(join(root, name), 'utf8')) : {};
  const m = /^(ios|android):(.+)$/.exec(env[DEVICE_OVERRIDE_ENV]?.trim() ?? '');
  if (m) devices[m[1] as 'ios' | 'android'] = m[2].trim();
  return devices;
}

const lit = (s: string, quote: string) => `${quote}${s.replace(/\\/g, '\\\\').replaceAll(quote, `\\${quote}`)}${quote}`;

/**
 * Inserts `device: '<name>'` into every `mobile({...})` of `platform` that has no `device` key yet.
 * Returns the new text, or undefined when there was nothing to change.
 */
export function setDevice(text: string, platform: 'ios' | 'android', device: string): string | undefined {
  const calls = findMobileCalls(text).filter((c) => c.platform === platform && !c.hasDevice);
  if (!calls.length) return undefined;
  let out = text;
  // back to front so earlier indexes stay valid
  for (const c of calls.reverse()) {
    const prop = `device: ${lit(device, c.quote ?? '"')}`;
    const insert = c.multiline ? `,\n${c.indent}${prop}` : `, ${prop}`;
    // a trailing comma after platform already? keep it simple: insert right after the platform property
    out = out.slice(0, c.insertAt) + insert + out.slice(c.insertAt);
  }
  return out;
}

/**
 * The literal `bundleId: '…'` of the e2e target whose engine is `mobile({ platform })`: the object literal that directly
 * encloses that `mobile({...})` call (never an outer one, which would hold every target's id). Fallback when the surface does not expose `pinnedApp`.
 */
export function bundleIdFor(text: string, platform: 'ios' | 'android'): string | undefined {
  const body = targetObjectFor(text, platform);
  return body === undefined ? undefined : /\bbundleId\s*:\s*(["'`])([^"'`$]+)\1/.exec(body)?.[2];
}

/** Source of the object literal that directly encloses the `mobile({ platform })` call (the e2e target), else undefined. */
function targetObjectFor(text: string, platform: 'ios' | 'android'): string | undefined {
  const r = targetRange(text, platform);
  return r && text.slice(r.start, r.end);
}

/** Index range [start, end) of the e2e target object enclosing the `mobile({ platform })` call, else undefined. */
function targetRange(text: string, platform: 'ios' | 'android'): { start: number; end: number } | undefined {
  for (const m of text.matchAll(/\bmobile\s*\(\s*\{/g)) {
    const open = m.index + m[0].length - 1;
    const close = matching(text, open);
    if (close === -1) continue;
    const p = /\bplatform\s*:\s*(["'])(ios|android)\1/.exec(text.slice(open + 1, close));
    if (p?.[2] !== platform) continue;
    for (let i = m.index - 1; i >= 0; i--) {
      if (text[i] !== '{') continue;
      const end = matching(text, i);
      if (end < close) continue;
      return { start: i, end };
    }
  }
  return undefined;
}

/**
 * Replaces the literal `bundleId` of the `mobile({ platform })` target with `id`, only when it is one of `placeholders` (what
 * `e2e init` writes: `Settings`, `com.android.settings`). Undefined when there is nothing to replace.
 */
export function replaceBundleId(text: string, platform: 'ios' | 'android', placeholders: readonly string[], id: string): string | undefined {
  const r = targetRange(text, platform);
  if (!r) return undefined;
  const body = text.slice(r.start, r.end);
  const m = /\bbundleId\s*:\s*(["'`])([^"'`$]+)\1/.exec(body);
  if (!m || !placeholders.includes(m[2])) return undefined;
  const at = r.start + m.index;
  return text.slice(0, at) + `bundleId: ${lit(id, m[1])}` + text.slice(at + m[0].length);
}

/** Appends `targets` (object literal sources) to the config's literal `targets: [ ... ]` array, else undefined. */
export function addTargets(text: string, targets: readonly string[]): string | undefined {
  const m = /\btargets\s*:\s*\[/.exec(text);
  if (!m || !targets.length) return undefined;
  const open = m.index + m[0].length - 1;
  const close = matching(text, open);
  if (close === -1) return undefined;
  const inner = text.slice(open + 1, close);
  const head = text.slice(0, close).trimEnd();
  const empty = head.endsWith('[');
  const comma = empty || head.endsWith(',') ? '' : ',';
  if (!inner.includes('\n')) return `${head}${comma}${empty ? '' : ' '}${targets.join(', ')}${text.slice(close)}`;
  const indent = (/\n([ \t]+)\S/.exec(inner) ?? [])[1] ?? '    ';
  const closeIndent = (/\n([ \t]*)$/.exec(text.slice(0, close)) ?? [])[1] ?? '';
  return `${head}${comma}${targets.map((t) => `\n${indent}${t},`).join('')}\n${closeIndent}${text.slice(close)}`;
}

/** The `{ name, engine: mobile({ platform, device }), app: { bundleId } }` literal init adds for a platform the config has no target for. */
export function targetLiteral(platform: 'ios' | 'android', device: string | undefined, bundleId: string, quote = "'"): string {
  const dev = device ? `, device: ${lit(device, quote)}` : '';
  return `{ name: ${lit(platform, quote)}, engine: mobile({ platform: ${lit(platform, quote)}${dev} }), app: { bundleId: ${lit(bundleId, quote)} } }`;
}

export type PermissionState = 'grant' | 'deny' | 'reset';

/**
 * The literal `app: { permissions: { camera: 'grant', ... } }` of the e2e target of `platform`, as name/state pairs. Textual like
 * {@link bundleIdFor}: only literal `name: 'state'` entries count (a computed map reads as none). e2e validates names and states itself.
 */
export function permissionsFor(text: string, platform: 'ios' | 'android'): Record<string, PermissionState> {
  const body = targetObjectFor(text, platform);
  const out: Record<string, PermissionState> = {};
  const at = body === undefined ? -1 : body.search(/\bpermissions\s*:\s*\{/);
  if (body === undefined || at === -1) return out;
  const open = body.indexOf('{', at);
  const close = matching(body, open);
  if (close === -1) return out;
  for (const m of body.slice(open + 1, close).matchAll(/(?:(["'])([\w-]+)\1|([\w-]+))\s*:\s*(["'])(grant|deny|reset)\4/g)) out[m[2] ?? m[3]] = m[5] as PermissionState;
  return out;
}

/** {@link permissionsFor} on the project's e2e.config.ts. */
export function configuredPermissions(root: string, platform: 'ios' | 'android'): Record<string, PermissionState> {
  const name = e2eConfigName(root);
  return name ? permissionsFor(readFileSync(join(root, name), 'utf8'), platform) : {};
}

/** {@link bundleIdFor} on the project's e2e.config.ts. */
export function configuredBundleId(root: string, platform: 'ios' | 'android'): string | undefined {
  const name = e2eConfigName(root);
  return name ? bundleIdFor(readFileSync(join(root, name), 'utf8'), platform) : undefined;
}

/** Default of the e2e runner's `transition` option, in ms (`DEFAULT_TRANSITION_MS` in @e2e-dev/mobile). */
export const DEFAULT_TRANSITION_MS = 500;

/**
 * The literal `transition: <ms>` of the `mobile({...})` call of `platform` (the first one), else undefined. Textual, like
 * {@link bundleIdFor}.
 */
export function transitionFor(text: string, platform: 'ios' | 'android'): number | undefined {
  for (const m of text.matchAll(/\bmobile\s*\(\s*\{/g)) {
    const open = m.index + m[0].length - 1;
    const close = matching(text, open);
    if (close === -1) continue;
    const body = text.slice(open + 1, close);
    if (/\bplatform\s*:\s*(["'])(ios|android)\1/.exec(body)?.[2] !== platform) continue;
    const t = /\btransition\s*:\s*(\d+(?:\.\d+)?)\s*(?=[,}\n]|$)/.exec(body);
    if (t) return Number(t[1]);
  }
  return undefined;
}

/** {@link transitionFor} on the project's e2e.config.ts, defaulting to the runner's 500 ms. */
export function configuredTransitionMs(root: string, platform: 'ios' | 'android'): number {
  const name = e2eConfigName(root);
  return (name ? transitionFor(readFileSync(join(root, name), 'utf8'), platform) : undefined) ?? DEFAULT_TRANSITION_MS;
}
