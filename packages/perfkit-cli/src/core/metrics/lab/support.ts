import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { dirname, join } from 'node:path';

/** `PERFKIT_METRICS=lab` selects the perfkit-sdk lab sink for CPU/RAM; anything else keeps the debugserver / `/proc` collectors. */
export const labSelected = (env: NodeJS.ProcessEnv = process.env): boolean => env.PERFKIT_METRICS === 'lab';

/** The launch argument the SDK reads for the lab host (takes precedence over env and Info.plist). */
export const LAB_HOST_ARG = 'PERFKIT_LAB_HOST';

/** First non-internal IPv4 address (the Mac's address on the network the phone is on). */
export function lanAddress(ifaces: ReturnType<typeof networkInterfaces> = networkInterfaces()): string | undefined {
  // en0 is Wi-Fi on a Mac; prefer it, then any other private address
  const all = Object.entries(ifaces).flatMap(([name, list]) => (list ?? []).filter((i) => i.family === 'IPv4' && !i.internal).map((i) => ({ name, address: i.address })));
  return (all.find((i) => i.name === 'en0') ?? all[0])?.address;
}

export const labHostUrl = (address: string, port: number): string => `http://${address}:${port}`;

/** Lab mode landed in the SDK with this source file (`ios-native-sdk` ships it into the pod). */
const LAB_MARKER = 'LabMode.swift';

function findUp(from: string, rel: string): string | undefined {
  for (let d = from; ; d = dirname(d)) {
    const p = join(d, 'node_modules', rel);
    if (existsSync(p)) return p;
    if (dirname(d) === d) return undefined;
  }
}

const hasFile = (dir: string, name: string): boolean => {
  try {
    return readdirSync(dir, { withFileTypes: true }).some((e) => (e.isDirectory() ? hasFile(join(dir, e.name), name) : e.name === name));
  } catch {
    return false;
  }
};

/**
 * Checks the app's installed `margelo-analytics-sdk` can stream in lab mode: the JS side exposes `PerformanceAnalytics.lab`
 * (`lab` in its config types) and the iOS sources carry `LabMode.swift`. Returns a message to fail with, or undefined when it does.
 */
export function labSupportProblem(root: string): string | undefined {
  const pkgJson = findUp(root, join('margelo-analytics-sdk', 'package.json'));
  if (!pkgJson) return 'perfkit lab metrics need the app to depend on margelo-analytics-sdk (perfkit-sdk), which is not installed in this project.';
  const dir = dirname(pkgJson);
  let version = 'unknown';
  try {
    version = JSON.parse(readFileSync(pkgJson, 'utf8')).version ?? version;
  } catch {
    // keep unknown
  }
  const native = hasFile(join(dir, 'ios'), LAB_MARKER);
  const js = ['src', 'lib', 'dist'].some((d) => {
    const base = join(dir, d);
    return existsSync(base) && hasLabApi(base);
  });
  if (js || native) return undefined;
  return `margelo-analytics-sdk ${version} in this project has no lab mode (PerformanceAnalytics.lab / ${LAB_MARKER} not found). Upgrade it to a perfkit-sdk release with lab mode, rebuild with perfkit-cli build ios, or unset PERFKIT_METRICS=lab.`;
}

function hasLabApi(base: string): boolean {
  try {
    for (const e of readdirSync(base, { withFileTypes: true })) {
      const p = join(base, e.name);
      if (e.isDirectory()) {
        if (hasLabApi(p)) return true;
      } else if (/\.(ts|tsx|js|mjs)$/.test(e.name) && /PERFKIT_LAB|configureLab|labWindow/.test(readFileSync(p, 'utf8'))) return true;
    }
  } catch {
    // unreadable: no
  }
  return false;
}

