/**
 * The mock bundle `perfkit-cli build` writes (`performance/generated/__bundle__.js`) and how the in-app interceptor picks a contract
 * from it. Pure: no Node or React Native imports, so the host (writer) and the app (reader) share one definition.
 */

/** What happens to a request no mock serves: `block` answers 503 (the default); `passthrough` sends it to the real network. Either way it is recorded. */
export type UnmockedPolicy = 'block' | 'passthrough';
export const DEFAULT_UNMOCKED: UnmockedPolicy = 'block';

export type PerfBundle = {
  /** testId → canonical route key (`GET default:/posts`) → fixture id. */
  contracts: Record<string, Record<string, string>>;
  /** fixture id → the response body as a JSON string (parsed at use: cheaper on Hermes than a big object literal). */
  bodies: Record<string, string>;
  /** testId → policy, written only for tests that opt into `passthrough` (absent = `block`). Absent in bundles of older perfkit-cli versions. */
  unmocked?: Record<string, UnmockedPolicy>;
};

/** Launch contract carried in the iOS launch args (`-PERF_CONTRACT <id>`) and the Android deep link (`perf://contract/<id>`). */
export const CONTRACT_ARG = 'PERF_CONTRACT';
export const CONTRACT_LINK = 'perf://contract/';

export const contractLink = (id: string) => `${CONTRACT_LINK}${encodeURIComponent(id)}`;

/** `perf://contract/<id>` → id; undefined for any other URL (the app's own deep links) or null. */
export function parseContractLink(url: string | null | undefined): string | undefined {
  if (!url || !url.startsWith(CONTRACT_LINK)) return undefined;
  const raw = url.slice(CONTRACT_LINK.length);
  if (!raw) return undefined;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export type Selection = {
  /** Canonical route key → JSON body string. */
  routes: Map<string, string>;
  /** Why some routes are not served (unknown id); undefined when nothing is wrong. */
  problem?: string;
  /** What to do with a request the contract does not serve. */
  unmocked: UnmockedPolicy;
};

/**
 * With an id: that test's routes. Unknown id: nothing is served (the build is stale or the id is wrong) and `problem` says so.
 * Without an id the caller fails the request (see `noContractMessage`); a route is never served on its own guess.
 */
export function selectContract(bundle: PerfBundle, id: string | undefined): Selection {
  const routes = new Map<string, string>();
  if (id === undefined) return { routes, unmocked: DEFAULT_UNMOCKED };
  const contract = Object.prototype.hasOwnProperty.call(bundle.contracts, id) ? bundle.contracts[id] : undefined;
  if (!contract) {
    const known = Object.keys(bundle.contracts);
    return { routes, unmocked: DEFAULT_UNMOCKED, problem: `contract '${id}' is not in the bundle (have: ${known.join(' | ') || 'none'}); rebuild with perfkit-cli build` };
  }
  for (const [route, fixture] of Object.entries(contract)) {
    const body = bundle.bodies[fixture];
    if (body !== undefined) routes.set(route, body);
  }
  return { routes, unmocked: bundle.unmocked && Object.prototype.hasOwnProperty.call(bundle.unmocked, id) && bundle.unmocked[id] === 'passthrough' ? 'passthrough' : DEFAULT_UNMOCKED };
}

/** Marks the interceptor writes with `performance.mark` for every unmocked request; they ride the lab stream to the host (see `core/metrics/lab/unmocked.ts`). */
export const UNMOCKED_START = 'perfkit.unmocked.start';
export const UNMOCKED_END = 'perfkit.unmocked.end';
/** Marks for served mocks: `perfkit.mock.ready` once when the interceptor starts (so the host knows this build reports), then `perfkit.mock.served <route key>` the first time a declared route answers a request. */
export const MOCK_READY = 'perfkit.mock.ready';
export const MOCK_SERVED = 'perfkit.mock.served';

/** Error for a request to a mocked origin when the app was launched without a contract id. */
export const noContractMessage = (request: string): string =>
  `${request} went to a mocked origin but no ${CONTRACT_ARG} was selected (iOS: launch argument -${CONTRACT_ARG} <id>; Android: deep link ${CONTRACT_LINK}<id>), ` +
  `so perfkit-cli cannot tell which test's mock to serve. Start the app through perfkit-cli run (it launches each test with its contract); an app opened by hand cannot be mocked.`;

/** Every route key any bundled test mocks, for origin discovery (literal origins, alias warnings). */
export function bundleRoutes(bundle: PerfBundle): Set<string> {
  const all = new Set<string>();
  for (const c of Object.values(bundle.contracts)) for (const r of Object.keys(c)) all.add(r);
  return all;
}
