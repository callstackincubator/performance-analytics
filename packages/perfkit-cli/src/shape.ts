/** Structural check of generated items against a normalised TS type source (from resolveTypeSource). No TS compiler. */

type Field = { optional: boolean; type: string };
type Shape = Record<string, Field>;

function splitTop(text: string, seps: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let cur = '';
  let quote = '';
  for (const c of text) {
    if (quote) {
      cur += c;
      if (c === quote) quote = '';
      continue;
    }
    if (c === '"' || c === "'" || c === '`') quote = c;
    if ('{[(<'.includes(c)) depth++;
    else if ('}])>'.includes(c)) depth--;
    if (depth === 0 && seps.includes(c)) {
      parts.push(cur);
      cur = '';
    } else cur += c;
  }
  parts.push(cur);
  return parts.map((p) => p.trim()).filter(Boolean);
}

function closing(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}' && --depth === 0) return i;
  }
  return text.length;
}

function parseObject(body: string): Shape {
  const shape: Shape = {};
  for (const f of splitTop(body, ';,')) {
    const m = /^(?:readonly\s+)?["']?([\w$]+)["']?(\?)?:(.+)$/s.exec(f);
    if (m) shape[m[1]] = { optional: !!m[2], type: m[3].trim() };
  }
  return shape;
}

export type Declarations = Map<string, string>;

/** name -> right-hand side (the `{...}` body or alias text) for each declaration in a normalised source. */
export function parseDeclarations(source: string): Declarations {
  const out: Declarations = new Map();
  const re = /(?:export\s+)?(?:type|interface)\s+(\w+)\s*=?\s*/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source))) {
    const start = re.lastIndex;
    if (source[start] === '{') {
      const end = closing(source, start);
      out.set(m[1], source.slice(start, end + 1));
      re.lastIndex = end + 1;
    } else {
      const end = source.indexOf(';', start);
      out.set(m[1], source.slice(start, end === -1 ? undefined : end));
    }
  }
  return out;
}

function isObj(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function checkType(value: unknown, type: string, decls: Declarations, depth: number, path: string): string | undefined {
  const alts = splitTop(type, '|');
  if (alts.length > 1) {
    const errs = alts.map((a) => checkType(value, a, decls, depth, path));
    return errs.some((e) => e === undefined) ? undefined : errs[0];
  }
  const t = type.trim().replace(/^\((.*)\)$/s, '$1');
  const bad = (want: string) => `${path} should be ${want}, got ${value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value}`;
  if (t === 'string') return typeof value === 'string' ? undefined : bad('string');
  if (t === 'number') return typeof value === 'number' && Number.isFinite(value) ? undefined : bad('number');
  if (t === 'boolean') return typeof value === 'boolean' ? undefined : bad('boolean');
  if (t === 'null') return value === null ? undefined : bad('null');
  if (t === 'undefined') return value === undefined ? undefined : bad('undefined');
  if (/^["'`].*["'`]$/s.test(t)) return value === t.slice(1, -1) ? undefined : bad(t);
  if (/^-?\d+(\.\d+)?$/.test(t)) return value === Number(t) ? undefined : bad(t);
  if (t === 'true' || t === 'false') return value === (t === 'true') ? undefined : bad(t);
  const arr = /^(.+)\[\]$/s.exec(t) ?? /^Array<(.+)>$/s.exec(t);
  if (arr) {
    if (!Array.isArray(value)) return bad('an array');
    for (let i = 0; i < value.length; i++) {
      const e = checkType(value[i], arr[1], decls, depth, `${path}[${i}]`);
      if (e) return e;
    }
    return undefined;
  }
  if (t.startsWith('{')) return checkObject(value, parseObject(t.slice(1, -1)), decls, depth, path);
  const ref = decls.get(t);
  if (ref !== undefined) {
    if (ref.startsWith('{')) return checkObject(value, parseObject(ref.slice(1, -1)), decls, depth, path);
    return checkType(value, ref, decls, depth, path);
  }
  return undefined; // unknown / generic / external type: not checked
}

function checkObject(value: unknown, shape: Shape, decls: Declarations, depth: number, path: string): string | undefined {
  if (!isObj(value)) return `${path} should be an object`;
  // Nested objects are checked one level deep (field names + primitives); deeper levels only need to be objects.
  if (depth > 1) return undefined;
  for (const [k, f] of Object.entries(shape)) {
    if (!(k in value)) {
      if (!f.optional) return `${path}.${k} is missing`;
      continue;
    }
    if (f.optional && value[k] === undefined) continue;
    const e = checkType(value[k], f.type, decls, depth + 1, `${path}.${k}`);
    if (e) return e;
  }
  for (const k of Object.keys(value)) if (!(k in shape)) return `${path}.${k} is not in the type`;
  return undefined;
}

/** Validates every item against the named type. Returns a short reason for the first failure. */
export function validateAgainstType(items: unknown[], source: string, typeName: string): string | undefined {
  const decls = parseDeclarations(source);
  if (!decls.has(typeName)) return undefined; // cannot derive a shape: skip rather than reject
  for (let i = 0; i < items.length; i++) {
    const e = checkType(items[i], typeName, decls, 0, `item[${i}]`);
    if (e) return `${e} (type ${typeName})`;
  }
  return undefined;
}

/** mock.describe: plain objects, all with the same key set. */
export function validateConsistent(items: unknown[]): string | undefined {
  let keys: string | undefined;
  for (let i = 0; i < items.length; i++) {
    if (!isObj(items[i])) return `item[${i}] is not a plain object`;
    const k = Object.keys(items[i] as object).sort().join(',');
    if (keys === undefined) keys = k;
    else if (k !== keys) return `item[${i}] has keys {${k}} but item[0] has {${keys}}; keys must be consistent`;
  }
  return undefined;
}
