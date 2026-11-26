import { bundleRoutes, noContractMessage, selectContract, CONTRACT_ARG, type PerfBundle, type Selection } from './contract.ts';
import { readContractAndHideLinks } from './linking.ts';
import { DEFAULT_ALIAS, classifyUrl, findRoute, isAlias, normalizeOrigin, originId, parseRoute } from './route.ts';

export type { PerfBundle } from './contract.ts';

/**
 * `perfkit-cli/native`: the in-app half of perf mocking. Runs in React Native (Hermes) and must not
 * import Node modules or anything from the harness side of the package.
 *
 * `startPerfMocking({ origins: { default: API, auth: AUTH }, bundle })` intercepts `fetch` and `XMLHttpRequest` (axios) for URLs under
 * an origin (`baseUrl: X` is sugar for `origins: { default: X }`). The URL is normalised (lowercase scheme+host, default port and
 * `#hash`/`?query` dropped), the longest origin prefix wins, and the route key is `METHOD alias:/path` (`GET default:/posts`).
 * Declared routes may use `:id` segments (exact routes win), and literal origins (`GET https://cdn.example.com/feed`).
 *
 * Mock bodies come from `bundle`, the file `perfkit-cli build` writes into the app (`performance/generated/__bundle__.js`); nothing
 * is fetched from the host. The bundle holds one contract per test; the launch picks which one is active:
 *  - iOS: launch argument `-PERF_CONTRACT <id>`, read synchronously with `Settings.get`.
 *  - Android: deep link `perf://contract/<id>`, read with `Linking.getInitialURL()` (async), awaited before the first request.
 *    perfkit-cli then hides `perf://` URLs from the app: `getInitialURL()` resolves `null` for them and `addEventListener('url')` skips them.
 *  - no id (app opened by hand): a request to a mocked origin fails with an error saying so; nothing is served on a guess.
 * A request to a mocked origin (the `origins` values, plus literal origins in the bundle) that the active contract has no route for
 * is answered 503 with one warning per route. Requests to any other http(s) origin are blocked (503, one warning per origin) so a
 * perf run never reaches the real network; non-http(s) URLs (relative, data:, file:) are never touched.
 */

export type PerfMockRequest = {
  method: string;
  /** Alias of the matched origin (`default`, `api`), or the literal origin (`https://cdn.example.com`). */
  origin: string;
  /** Path under the origin, without the query string, e.g. `/users`. */
  path: string;
  /** Raw query string without `?`, empty when absent. */
  query: string;
  /** Canonical key `METHOD alias:/path`. */
  route: string;
  url: string;
};

export type PerfMockingOptions = {
  /** The bundle `perfkit-cli build` wrote: `require('../../../performance/generated/__bundle__')` inside the `PERF_MOCKING` guard. */
  bundle: PerfBundle;
  /** Alias → origin (`{ default: API_BASE, auth: AUTH_BASE }`); the app owns this map (it knows its hosts per environment). Contracts reference aliases: `GET /x` is `default`, `GET auth:/x` is `auth`. A value may carry a path prefix. */
  origins?: Record<string, string>;
  /** Sugar for `origins: { default: baseUrl }`. */
  baseUrl?: string;
  /** Where the contract id comes from. Default: iOS `Settings.get('PERF_CONTRACT')`, Android `Linking.getInitialURL()` (`perf://contract/<id>`). May be async. Mainly for tests. */
  contractId?: () => string | undefined | Promise<string | undefined>;
  /** Prefix for console warnings. */
  label?: string;
};

const JSON_HEADERS = { 'content-type': 'application/json' };

export type PerfMockingHandle = (() => void) & {
  /** Resolves once the contract is selected (immediately on iOS, after `Linking.getInitialURL()` on Android); never rejects. */
  ready: Promise<void>;
  /** True once the contract is selected. */
  isReady: () => boolean;
  /** The contract id this launch selected (undefined: none given, or not ready yet). */
  contract: () => string | undefined;
};

let active: PerfMockingHandle | undefined;

/** Default contract reader (see `PerfMockingOptions.contractId`). Lazy `require`: this module also loads under Node in tests. `restore` undoes the Android `Linking` wrap. */
function readLaunchContract(): { id: string | undefined | Promise<string | undefined>; restore?: () => void } {
  let rn: any;
  try {
    rn = require('react-native');
  } catch {
    return { id: undefined };
  }
  if (rn?.Platform?.OS === 'ios') {
    const v = rn.Settings?.get?.(CONTRACT_ARG);
    return { id: typeof v === 'string' && v ? v : undefined };
  }
  if (rn?.Platform?.OS === 'android' && rn.Linking) {
    const r = readContractAndHideLinks(rn.Linking);
    return { id: r.id, restore: r.restore };
  }
  return { id: undefined };
}

/** Starts intercepting and serving from the bundle; returns `stop()` (restores the original `fetch` and `XMLHttpRequest`) with `ready`/`isReady()`. Idempotent. */
export function startPerfMocking(options: PerfMockingOptions): PerfMockingHandle {
  if (active) return active;
  const g = globalThis as any;
  const bundle = options.bundle;
  if (!bundle || typeof bundle !== 'object' || !bundle.contracts || !bundle.bodies) {
    throw new Error("startPerfMocking: pass the bundle perfkit-cli build wrote: bundle: require('../../../performance/generated/__bundle__')");
  }
  const originEntries = resolveOrigins(options);
  if ('unmocked' in options) throw new Error("startPerfMocking: the unmocked option is gone; requests to the listed origins that the contract does not mock are always blocked, and so are requests to any other http(s) origin");
  const label = options.label ?? '[perf-mock]';
  const realFetch: typeof fetch = g.fetch.bind(g);

  // Origins every bundled test could mock: literal ones are intercepted from the first request, before the contract is known.
  const literalOrigins = new Set<string>();
  const warnedAlias = new Set<string>();
  for (const key of bundleRoutes(bundle)) {
    const p = parseRoute(key);
    if (!p) continue;
    if ('literal' in p.origin) literalOrigins.add(p.origin.literal);
    else if (!originEntries.some((o) => o[0] === (p.origin as { alias: string }).alias) && !warnedAlias.has(p.origin.alias)) {
      warnedAlias.add(p.origin.alias);
      console.warn(`${label} a bundled contract mocks origin alias '${p.origin.alias}' (${key}) but startPerfMocking({ origins }) has no such alias; those routes will never match.`);
    }
  }
  const warnedUnmocked = new Set<string>();

  type Decision = { kind: 'mock'; req: PerfMockRequest } | { kind: 'pass' } | { kind: 'block' };
  const decide = (method: string, url: string): Decision => {
    const c = classifyUrl(method, url, originEntries, literalOrigins);
    if (c.kind === 'mock') {
      const q = url.replace(/#.*$/, '');
      const qi = q.indexOf('?');
      return { kind: 'mock', req: { method: c.method, origin: originId(c.origin), path: c.path, query: qi === -1 ? '' : q.slice(qi + 1), route: c.route, url } };
    }
    // Not an http(s) URL (relative, data:, file:): never touched.
    if (!c.origin) return { kind: 'pass' };
    if (!warnedUnmocked.has(c.origin)) {
      warnedUnmocked.add(c.origin);
      console.warn(
        `${label} blocked request to unmocked origin ${c.origin} (${method.toUpperCase()} ${url}). ` +
          `Add it to startPerfMocking({ origins }) and mock its routes. Warned once per origin.`,
      );
    }
    return { kind: 'block' };
  };

  // ---- contract selection: sync when the reader is (iOS), awaited before the first mocked request when it is not (Android) ----
  let selection: Selection | undefined;
  let contractId: string | undefined;
  let bodyCache: Map<string, string> | undefined;
  const finish = (id: string | undefined) => {
    contractId = id;
    selection = selectContract(bundle, id);
    bodyCache = selection.routes;
    if (selection.problem) console.warn(`${label} ${selection.problem}`);
  };
  let restoreLinking: (() => void) | undefined;
  let pending: Promise<void> = Promise.resolve();
  try {
    let first: string | undefined | Promise<string | undefined>;
    if (options.contractId) first = options.contractId();
    else {
      const r = readLaunchContract();
      first = r.id;
      restoreLinking = r.restore;
    }
    if (first && typeof (first as Promise<unknown>).then === 'function') {
      pending = (first as Promise<string | undefined>).then(finish, () => finish(undefined));
    } else {
      finish(first as string | undefined);
    }
  } catch {
    finish(undefined);
  }

  const warnedRoute = new Set<string>();
  async function resolve(req: PerfMockRequest): Promise<{ status: number; text: string }> {
    if (!selection) await pending;
    if (contractId === undefined) throw new Error(`${label} ${noContractMessage(`${req.method} ${req.url}`)}`);
    const routes = bodyCache!;
    const key = findRoute(routes.keys(), req.route);
    const text = key === undefined ? undefined : routes.get(key);
    if (text !== undefined) return { status: 200, text };
    if (!warnedRoute.has(req.route)) {
      warnedRoute.add(req.route);
      console.warn(
        `${label} no mock for ${req.route} in contract '${contractId}': answering 503. ` +
          `Add perf.mock('${req.route.replace(/ default:/, ' ')}', …) to the test. Warned once per route.`,
      );
    }
    return { status: 503, text: '' };
  }

  // ---- fetch ----
  g.fetch = async (input: any, init?: any) => {
    const url = typeof input === 'string' ? input : (input?.url ?? String(input));
    const method: string = init?.method || (typeof input === 'object' ? input?.method : undefined) || 'GET';
    const d = decide(method, url);
    if (d.kind === 'pass') return realFetch(input, init);
    if (d.kind === 'block') return new g.Response(null, { status: 503 });
    const r = await resolve(d.req);
    return new g.Response(r.status === 503 ? null : r.text, { status: r.status, headers: JSON_HEADERS });
  };

  // ---- XMLHttpRequest ----
  const XHR = g.XMLHttpRequest;
  const proto = XHR?.prototype;
  const realOpen = proto?.open;
  const realSend = proto?.send;
  const realAbort = proto?.abort;
  const MOCK = Symbol('perfMock');

  if (proto) {
    proto.open = function (this: any, method: string, url: string, ...rest: unknown[]) {
      const u = String(url);
      const d = decide(method, u);
      this[MOCK] = d.kind === 'mock' ? { req: d.req, aborted: false } : d.kind === 'block' ? { blocked: u, aborted: false } : undefined;
      return realOpen.call(this, method, url, ...rest);
    };

    proto.send = function (this: any, body?: unknown) {
      const state = this[MOCK];
      if (!state) return realSend.call(this, body);
      if (state.blocked) {
        Promise.resolve().then(() => {
          if (!state.aborted) deliverXhr(this, state.blocked, 503, '');
        });
        return;
      }
      // Readystate/response are shadowed with own properties; a served request never reaches the native layer.
      resolve(state.req).then(
        (r) => {
          if (!state.aborted) deliverXhr(this, state.req.url, r.status, r.text);
        },
        (e) => {
          // no contract: a network-level failure for the app, the reason on the console
          console.error(String(e?.message ?? e));
          if (state.aborted) return;
          define(this, { readyState: 4, status: 0 });
          fire(this, 'readystatechange');
          fire(this, 'error');
          fire(this, 'loadend');
        },
      );
    };

    proto.abort = function (this: any) {
      const state = this[MOCK];
      if (!state) return realAbort.call(this);
      state.aborted = true;
      define(this, { readyState: 4, status: 0 });
      fire(this, 'readystatechange');
      fire(this, 'abort');
      fire(this, 'loadend');
    };
  }

  const stop = (() => {
    g.fetch = realFetch;
    restoreLinking?.();
    if (proto) {
      proto.open = realOpen;
      proto.send = realSend;
      proto.abort = realAbort;
    }
    active = undefined;
  }) as PerfMockingHandle;
  stop.ready = pending;
  stop.isReady = () => selection !== undefined;
  stop.contract = () => contractId;
  active = stop;
  return stop;
}

function define(xhr: any, props: Record<string, unknown>) {
  for (const [k, value] of Object.entries(props)) {
    Object.defineProperty(xhr, k, { value, configurable: true, writable: true });
  }
}

function fire(xhr: any, type: string) {
  const Ev = (globalThis as any).Event;
  if (typeof xhr.dispatchEvent === 'function' && typeof Ev === 'function') {
    // RN's XHR is an EventTarget whose `on<type>` setters register listeners, so this reaches both.
    xhr.dispatchEvent(new Ev(type));
  } else {
    xhr[`on${type}`]?.call(xhr, { type, target: xhr });
  }
}

function deliverXhr(xhr: any, url: string, status: number, text: string) {
  const type = xhr.responseType || '';
  let response: unknown = text;
  if (type === 'json') {
    try {
      response = text ? JSON.parse(text) : null;
    } catch {
      response = null;
    }
  }
  const headers = status === 503 ? '' : 'content-type: application/json\r\n';
  define(xhr, {
    status,
    statusText: status === 200 ? 'OK' : status === 503 ? 'Service Unavailable' : '',
    responseURL: url,
    responseText: type === '' || type === 'text' ? text : '',
    response,
    getAllResponseHeaders: () => headers,
    getResponseHeader: (name: string) =>
      status === 200 && name.toLowerCase() === 'content-type' ? 'application/json' : null,
  });
  for (const state of [2, 3, 4]) {
    define(xhr, { readyState: state });
    fire(xhr, 'readystatechange');
  }
  fire(xhr, 'load');
  fire(xhr, 'loadend');
}

/** `origins` + `baseUrl` sugar → validated `[alias, normalisedOrigin]` pairs (empty values are skipped: they mock nothing). */
function resolveOrigins(options: PerfMockingOptions): Array<[string, string]> {
  const map: Record<string, string> = { ...options.origins };
  if (options.baseUrl !== undefined) {
    if (map[DEFAULT_ALIAS] !== undefined) throw new Error(`startPerfMocking: pass either baseUrl or origins.${DEFAULT_ALIAS}, not both`);
    map[DEFAULT_ALIAS] = options.baseUrl;
  }
  const out: Array<[string, string]> = [];
  for (const [alias, value] of Object.entries(map)) {
    if (!isAlias(alias)) throw new Error(`startPerfMocking: origin alias '${alias}' must match /^[A-Za-z][\\w-]*$/`);
    if (!value) continue;
    const n = normalizeOrigin(value);
    if (!n) throw new Error(`startPerfMocking: origins.${alias} ('${value}') must be an absolute URL like https://api.example.com`);
    out.push([alias, n]);
  }
  return out;
}
