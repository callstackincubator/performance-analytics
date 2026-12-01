import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_WIRING } from './init.ts';
import { parseRoute } from './native/route.ts';

/**
 * Mocks that can never match: a contract mocks `GET /items` (alias `default`) but the app's mocking file leaves that origin empty
 * (`const API_BASE = ""`, what `init` writes until it is set) or a TODO, so no request is ever treated as the mocked origin. The only
 * sign at run time is a console warning in the app, and with `perf.network({ unmocked: 'passthrough' })` the run silently uses the
 * real API. This reads the file `init` writes, heuristically: anything it cannot read with confidence (computed values, spreads,
 * imports) is left alone, never reported.
 */

/** `//` and block comments removed, string literals kept intact. */
export function stripComments(src: string): string {
  let out = '';
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === '"' || c === "'" || c === '`') {
      let j = i + 1;
      while (j < src.length && src[j] !== c) j += src[j] === '\\' ? 2 : 1;
      out += src.slice(i, j + 1);
      i = j;
    } else if (c === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      i = end < 0 ? src.length : end + 1;
    } else out += c;
  }
  return out;
}

export type OriginValue = { alias: string; /** The literal's text; undefined when the value is not a plain string or a constant of one. */ value?: string };

/** The `ORIGINS` / `origins: { … }` map of a mocking file: its aliases with their literal values, and whether every entry was understood. */
export function parseOrigins(source: string): { entries: OriginValue[]; complete: boolean } | undefined {
  const src = stripComments(source);
  const consts = new Map<string, string>();
  for (const m of src.matchAll(/\bconst\s+(\w+)\s*(?::[^=;\n]+)?=\s*(["'])((?:\\.|(?!\2).)*)\2\s*;?/g)) consts.set(m[1], m[3]);
  const open = /(?:\bORIGINS\b[^=\n]*=|\borigins\s*:)\s*\{/.exec(src);
  if (!open) return undefined;
  let depth = 1;
  let i = open.index + open[0].length;
  const start = i;
  for (; i < src.length && depth; i++) depth += src[i] === '{' ? 1 : src[i] === '}' ? -1 : 0;
  const body = src.slice(start, depth ? src.length : i - 1);
  const entries: OriginValue[] = [];
  let complete = !body.includes('...') && !depth;
  for (const raw of body.split(/,(?![^"']*["'][^"']*(?:,|$))/)) {
    const part = raw.trim();
    if (!part) continue;
    const m = /^(?:(\w+)|["']([^"']+)["'])\s*:\s*([\s\S]+)$/.exec(part);
    if (!m) {
      complete = false;
      continue;
    }
    const v = m[3].trim();
    const lit = /^(["'])((?:\\.|(?!\1).)*)\1$/.exec(v);
    entries.push({ alias: m[1] ?? m[2], value: lit ? lit[2] : /^\w+$/.test(v) ? consts.get(v) : undefined });
  }
  return { entries, complete };
}

/** The mocking file of the app: the one `init` writes, else a source file that calls `startPerfMocking`. */
export function findMockingFile(root: string): string | undefined {
  if (existsSync(join(root, DEFAULT_WIRING))) return DEFAULT_WIRING;
  const walk = (dir: string, depth: number): string | undefined => {
    let names: import('node:fs').Dirent[];
    try {
      names = readdirSync(join(root, dir), { withFileTypes: true });
    } catch {
      return undefined;
    }
    for (const d of names) {
      const rel = dir ? `${dir}/${d.name}` : d.name;
      if (d.isFile() && /\.(ts|tsx|js|jsx|mjs|cjs)$/.test(d.name)) {
        try {
          if (readFileSync(join(root, rel), 'utf8').includes('startPerfMocking(')) return rel;
        } catch {}
      }
    }
    if (depth === 0) return undefined;
    for (const d of names) {
      if (!d.isDirectory() || /^(node_modules|ios|android|\.|build|dist|performance)/.test(d.name)) continue;
      const hit = walk(dir ? `${dir}/${d.name}` : d.name, depth - 1);
      if (hit) return hit;
    }
    return undefined;
  };
  return walk('src', 4) ?? walk('', 1);
}

/**
 * One line per origin alias that contracts mock but the mocking file leaves empty, a TODO, or does not list. `tests` is anything with
 * `mocks` keyed by route. Empty when there is no mocking file, it cannot be read, or all is in order.
 */
export function originProblems(root: string, tests: readonly { mocks: Record<string, unknown> }[]): string[] {
  const used = new Map<string, number>();
  for (const t of tests) {
    for (const route of Object.keys(t.mocks)) {
      const p = parseRoute(route);
      if (p && 'alias' in p.origin) used.set(p.origin.alias, (used.get(p.origin.alias) ?? 0) + 1);
    }
  }
  if (!used.size) return [];
  const file = findMockingFile(root);
  if (!file) return [];
  let parsed: ReturnType<typeof parseOrigins>;
  try {
    parsed = parseOrigins(readFileSync(join(root, file), 'utf8'));
  } catch {
    return [];
  }
  if (!parsed) return [];
  const out: string[] = [];
  for (const [alias, n] of used) {
    const routes = `${n} mocked route${n === 1 ? '' : 's'}`;
    const e = parsed.entries.find((x) => x.alias === alias);
    const fix = alias === 'default' ? `set API_BASE to your API origin (e.g. "https://api.yourapp.com")` : `set origins.${alias} to that API's origin`;
    if (!e) {
      if (parsed.complete) out.push(`${file}: contracts mock origin '${alias}' (${routes}) but its origins map has no '${alias}': those routes can never match. Add it, then rebuild.`);
    } else if (e.value !== undefined && (e.value.trim() === '' || /\bTODO\b/i.test(e.value))) {
      out.push(`${file}: origin '${alias}' is ${e.value.trim() === '' ? 'empty' : 'a TODO'} but contracts mock ${routes} on it: those routes can never match${alias === 'default' ? ', so the run uses the real API under perf.network({ unmocked: \'passthrough\' }) and gets 503s otherwise' : ''}. ${fix[0].toUpperCase()}${fix.slice(1)}, then rebuild.`);
    }
  }
  return out;
}
