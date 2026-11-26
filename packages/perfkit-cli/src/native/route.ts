/**
 * Route grammar and matching shared by the host (scope validation, bundling) and the in-app interceptor.
 * Pure: no Node or React Native imports.
 *
 * Route forms (what `perf.mock` accepts):
 *   `GET /posts`                      default origin (alias `default`)
 *   `GET api:/posts`                  alias declared in the app's `origins`
 *   `GET https://cdn.example.com/feed` literal origin
 * Canonical key (what the host and the app exchange): `METHOD alias:/path`, or `METHOD https://host/path` for literal origins.
 * Path segments starting with `:` match any single non-empty segment (`GET api:/posts/:id`).
 */

export const DEFAULT_ALIAS = 'default';

const ALIAS = /^[A-Za-z][\w-]*$/;
const METHOD = /^[A-Z]+$/;

export type Origin = { alias: string } | { literal: string };
export type ParsedRoute = { method: string; origin: Origin; path: string };

export const isAlias = (s: string) => ALIAS.test(s);

const DEFAULT_PORTS: Record<string, string> = { 'http:': '80', 'https:': '443' };

/** Splits `scheme://host[:port][/path][?query][#hash]`. RN's URL lacks reliable parsing, so this is by hand. */
function split(url: string): { scheme: string; host: string; port: string; rest: string } | undefined {
  const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/([^/?#]*)(.*)$/.exec(url.trim());
  if (!m) return undefined;
  const scheme = m[1].toLowerCase() + ':';
  let auth = m[2];
  const at = auth.lastIndexOf('@');
  if (at !== -1) auth = auth.slice(at + 1);
  const hp = /^(\[[^\]]*\]|[^:]*)(?::(\d*))?$/.exec(auth);
  const host = hp ? hp[1] : auth;
  let port = hp?.[2] ?? '';
  if (port === DEFAULT_PORTS[scheme]) port = '';
  return { scheme, host: host.toLowerCase(), port, rest: m[3] };
}

/** `https://API.Example.com:443/x?y#z` → `{ origin: 'https://api.example.com', path: '/x' }`. Undefined when `url` has no scheme://host. */
export function normalizeUrl(url: string): { origin: string; path: string } | undefined {
  const s = split(url);
  if (!s) return undefined;
  const path = s.rest.replace(/[?#].*$/s, '') || '/';
  return { origin: `${s.scheme}//${s.host}${s.port ? `:${s.port}` : ''}`, path };
}

/** Normalised origin string for an `origins` value; keeps a path prefix (`https://x.com/v1`), drops a trailing slash. Undefined when invalid/empty. */
export function normalizeOrigin(value: string): string | undefined {
  const n = normalizeUrl(value);
  if (!n) return undefined;
  return n.origin + (n.path === '/' ? '' : n.path.replace(/\/+$/, ''));
}

export function parseRoute(route: string): ParsedRoute | undefined {
  const sp = route.indexOf(' ');
  if (sp < 1) return undefined;
  const method = route.slice(0, sp);
  const target = route.slice(sp + 1);
  if (!METHOD.test(method) || /\s/.test(target) || /[?#]/.test(target)) return undefined;
  if (/^https?:\/\//i.test(target)) {
    const n = normalizeUrl(target);
    if (!n || !n.origin.slice(n.origin.indexOf('//') + 2)) return undefined;
    return { method, origin: { literal: n.origin }, path: n.path };
  }
  if (target.startsWith('/')) return { method, origin: { alias: DEFAULT_ALIAS }, path: target };
  const colon = target.indexOf(':/');
  if (colon > 0 && ALIAS.test(target.slice(0, colon))) return { method, origin: { alias: target.slice(0, colon) }, path: target.slice(colon + 1) };
  return undefined;
}

export const originId = (o: Origin) => ('alias' in o ? o.alias : o.literal);

export function formatRoute(r: ParsedRoute): string {
  return 'alias' in r.origin ? `${r.method} ${r.origin.alias}:${r.path}` : `${r.method} ${r.origin.literal}${r.path}`;
}

/** Any accepted route form → canonical key; undefined when the route is invalid. */
export function canonicalRoute(route: string): string | undefined {
  const p = parseRoute(route);
  return p ? formatRoute(p) : undefined;
}

const isParamSegment = (s: string) => s.length > 1 && s[0] === ':';

/** Concrete route key → the declared key serving it: exact first, then `:param` routes (most literal segments wins). */
export function findRoute(keys: Iterable<string>, route: string): string | undefined {
  const want = parseRoute(route);
  if (!want) return undefined;
  const wantKey = formatRoute(want);
  const wantSegs = want.path.split('/');
  const wantOrigin = originId(want.origin);
  let best: string | undefined;
  let bestLiterals = -1;
  for (const key of keys) {
    if (key === wantKey) return key;
    if (!key.includes('/:')) continue;
    const k = parseRoute(key);
    if (!k || k.method !== want.method || originId(k.origin) !== wantOrigin) continue;
    const segs = k.path.split('/');
    if (segs.length !== wantSegs.length) continue;
    let literals = 0;
    let ok = true;
    for (let i = 0; i < segs.length; i++) {
      if (isParamSegment(segs[i])) {
        if (!wantSegs[i]) ok = false;
      } else if (segs[i] === wantSegs[i]) literals++;
      else ok = false;
      if (!ok) break;
    }
    if (ok && literals > bestLiterals) {
      best = key;
      bestLiterals = literals;
    }
  }
  return best;
}

export type Classified =
  | { kind: 'mock'; method: string; origin: Origin; path: string; route: string }
  | { kind: 'other'; origin?: string };

/**
 * Decides whether a request URL belongs to a mocked origin: the longest matching `origins` entry wins; otherwise a literal
 * origin that some declared route uses. `origins` values must already be normalised (`normalizeOrigin`).
 */
export function classifyUrl(method: string, url: string, origins: Array<[alias: string, origin: string]>, literalOrigins: ReadonlySet<string>): Classified {
  const n = normalizeUrl(url);
  if (!n) return { kind: 'other' };
  const full = n.origin + (n.path === '/' ? '' : n.path);
  let hit: [string, string] | undefined;
  for (const o of origins) {
    if ((full === o[1] || full.startsWith(`${o[1]}/`)) && (!hit || o[1].length > hit[1].length)) hit = o;
  }
  const m = method.toUpperCase();
  if (hit) {
    const path = full.slice(hit[1].length) || '/';
    const origin: Origin = { alias: hit[0] };
    return { kind: 'mock', method: m, origin, path, route: formatRoute({ method: m, origin, path }) };
  }
  if (literalOrigins.has(n.origin)) {
    const origin: Origin = { literal: n.origin };
    return { kind: 'mock', method: m, origin, path: n.path, route: formatRoute({ method: m, origin, path: n.path }) };
  }
  return { kind: 'other', origin: n.origin };
}
