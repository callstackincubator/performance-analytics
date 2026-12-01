import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PackageManager } from './init.ts';

/**
 * Do the installed e2e packages fit together? `e2e init` writes a caret range for `@e2e-dev/mobile` that can resolve to a release
 * needing a newer `e2e` and `@e2e-dev/core`, which only surfaces later as "Cannot find package '@e2e-dev/core'". This checks the
 * *installed* versions against each other's peer ranges and against the range perfkit-cli supports (its own peerDependencies).
 */

export const E2E_PACKAGES = ['e2e', '@e2e-dev/mobile', '@e2e-dev/core'] as const;

type V = [number, number, number];

const parseV = (s: string): V | undefined => {
  const m = /^v?(\d+)(?:\.(\d+|x|\*))?(?:\.(\d+|x|\*))?/i.exec(s.trim());
  if (!m) return undefined;
  const n = (x?: string) => (x === undefined || /[x*]/i.test(x) ? 0 : Number(x));
  return [n(m[1]), n(m[2]), n(m[3])];
};
const cmp = (a: V, b: V) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

/** One comparator (`>=1.2.3`, `<1`, `^0.2.0`, `~1.2`, `1.2.3`, `*`) against a version. Unknown syntax counts as satisfied: a heuristic never blocks. */
function comparator(v: V, c: string): boolean {
  if (c === '' || c === '*' || c === 'x' || c === 'latest') return true;
  const m = /^(>=|<=|>|<|=|\^|~)?\s*(.+)$/.exec(c);
  const base = m && parseV(m[2]);
  if (!m || !base) return true;
  const op = m[1] ?? '=';
  switch (op) {
    case '>=': return cmp(v, base) >= 0;
    case '>': return cmp(v, base) > 0;
    case '<=': return cmp(v, base) <= 0;
    case '<': return cmp(v, base) < 0;
    case '~': return cmp(v, base) >= 0 && cmp(v, [base[0], base[1] + 1, 0]) < 0;
    case '^': {
      const upper: V = base[0] > 0 ? [base[0] + 1, 0, 0] : base[1] > 0 ? [0, base[1] + 1, 0] : [0, 0, base[2] + 1];
      return cmp(v, base) >= 0 && cmp(v, upper) < 0;
    }
    default: return cmp(v, base) === 0;
  }
}

/** Whether `version` satisfies the semver `range` (`||` alternatives, space-separated comparators). Prerelease tags are ignored. */
export function satisfies(version: string, range: string): boolean {
  const v = parseV(version);
  if (!v) return true;
  return range.split('||').some((alt) => alt.replace(/(>=|<=|>|<|=|\^|~)\s+/g, '$1').trim().split(/\s+/).every((c) => comparator(v, c)));
}

type Manifest = { version?: string; peerDependencies?: Record<string, string>; devDependencies?: Record<string, string> };

/** package.json of the installed `name`, found from `root` upward through node_modules (hoisted workspaces included). */
export function installedManifest(root: string, name: string): Manifest | undefined {
  for (let dir = root; ; dir = dirname(dir)) {
    const f = join(dir, 'node_modules', name, 'package.json');
    if (existsSync(f)) {
      try {
        return JSON.parse(readFileSync(f, 'utf8'));
      } catch {
        return undefined;
      }
    }
    if (dirname(dir) === dir) return undefined;
  }
}

const ownManifest = (): Manifest => {
  try {
    return JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8'));
  } catch {
    return {};
  }
};

export type VersionProblem = { name: string; problem: string; fix: string };

/** The command that installs `specs` as exact devDependencies. */
const addArgv = (pm: PackageManager, specs: string[]): string[] =>
  pm === 'yarn' ? ['yarn', 'add', '-D', '-E', ...specs] : pm === 'pnpm' ? ['pnpm', 'add', '-D', '-E', ...specs] : pm === 'bun' ? ['bun', 'add', '-d', '--exact', ...specs] : ['npm', 'install', '-D', '-E', ...specs];

/**
 * Mismatches among the installed e2e packages, as one entry (the fix reinstalls the whole set at the versions perfkit-cli is tested
 * with, so one command settles every mismatch). Empty when nothing is installed yet or everything fits. `own` is injected in tests.
 */
export function versionProblems(root: string, pm: PackageManager, own: Manifest = ownManifest()): VersionProblem[] {
  const installed: Record<string, Manifest | undefined> = {};
  for (const n of E2E_PACKAGES) installed[n] = installedManifest(root, n);
  const lines: string[] = [];
  const have = (n: string) => installed[n]?.version;
  // perfkit-cli's own supported range
  for (const n of E2E_PACKAGES) {
    const v = have(n);
    const range = own.peerDependencies?.[n];
    if (v && range && !satisfies(v, range)) lines.push(`${n} ${v} is outside the range perfkit-cli supports (${range})`);
  }
  // each installed package's peers on the others
  for (const n of E2E_PACKAGES) {
    const m = installed[n];
    if (!m?.version) continue;
    for (const [dep, range] of Object.entries(m.peerDependencies ?? {})) {
      if (!(E2E_PACKAGES as readonly string[]).includes(dep)) continue;
      const v = have(dep);
      if (!v) lines.push(`${n} ${m.version} needs ${dep} ${range}, which is not installed`);
      else if (!satisfies(v, range)) lines.push(`${n} ${m.version} needs ${dep} ${range}, but ${v} is installed`);
    }
  }
  if (!lines.length) return [];
  const specs = E2E_PACKAGES.filter((n) => own.devDependencies?.[n]).map((n) => `${n}@${own.devDependencies![n]}`);
  const fix = addArgv(pm, specs.length ? specs : E2E_PACKAGES.map((n) => `${n}@latest`)).join(' ');
  return [{ name: 'e2e package versions', problem: lines.join('\n  '), fix }];
}
