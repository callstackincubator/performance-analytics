/**
 * Git side of `perfkit-cli compare`: which commit is the base, a reusable worktree of it, and getting the HEAD's perf contracts and
 * dependencies into that worktree so the base can be built and measured with exactly the same contracts.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { CONFIG_FILES } from './build.ts';
import { E2E_CONFIG_FILES } from './e2e-config.ts';
import { packageManager, type PackageManager } from './init.ts';

export const git = (cwd: string, args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const tryGit = (cwd: string, args: string[]): string | undefined => {
  try {
    return git(cwd, args);
  } catch {
    return undefined;
  }
};

export type RefInfo = { ref: string; sha: string };

/** Branches tried, in order, for the default base: the merge-base of HEAD with the first that exists, so a branch is compared with where it left main. */
export const DEFAULT_BASES = ['main', 'origin/main', 'master', 'origin/master'];

/** `--base <ref>` verbatim (any commit-ish), else the merge-base of HEAD and the default branch. Throws a message saying what to pass. */
export function resolveBase(cwd: string, ref?: string): RefInfo {
  if (ref) {
    const sha = tryGit(cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
    if (!sha) throw new Error(`--base '${ref}' is not a commit, branch or tag in this repository`);
    return { ref, sha };
  }
  for (const c of DEFAULT_BASES) {
    const sha = tryGit(cwd, ['merge-base', 'HEAD', c]);
    if (sha) return { ref: c, sha };
  }
  throw new Error(`no ${DEFAULT_BASES[0]} branch to compare with; pass --base <branch|tag|commit>`);
}

export type HeadInfo = RefInfo & { dirty: boolean };

/** The checked-out commit and whether the working tree differs from it. Head is always the working tree as it is, built as it is. */
export function headInfo(cwd: string): HeadInfo {
  const sha = git(cwd, ['rev-parse', 'HEAD']);
  const branch = tryGit(cwd, ['symbolic-ref', '--short', '--quiet', 'HEAD']) ?? 'HEAD';
  return { ref: branch, sha, dirty: git(cwd, ['status', '--porcelain']).length > 0 };
}

export const repoRootOf = (cwd: string): string => git(cwd, ['rev-parse', '--show-toplevel']);

/**
 * Where the base worktree lives: outside the repository (so it never shows in `git status` and watchers of the repo ignore it), one per
 * repository and commit, kept between compares so a second compare reuses its dependencies and build caches.
 */
export function worktreeDir(repoRoot: string, sha: string, home: string = homedir()): string {
  return join(home, '.perfkit', 'compare', createHash('sha256').update(repoRoot).digest('hex').slice(0, 8), sha.slice(0, 9));
}

/** The worktree of `sha` at `dir`: created, or (when it exists) reset to `sha` with untracked files removed (ignored build output is kept). */
export function ensureWorktree(repoRoot: string, sha: string, dir: string): void {
  if (existsSync(join(dir, '.git'))) {
    git(dir, ['checkout', '--force', '--detach', sha]);
    git(dir, ['clean', '-fd']);
    return;
  }
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dirname(dir), { recursive: true });
  git(repoRoot, ['worktree', 'add', '--detach', dir, sha]);
}

export function removeWorktree(repoRoot: string, dir: string): void {
  tryGit(repoRoot, ['worktree', 'remove', '--force', dir]);
  rmSync(dir, { recursive: true, force: true });
  tryGit(repoRoot, ['worktree', 'prune']);
}

const hashFiles = (root: string, files: string[]): string => {
  const h = createHash('sha256');
  for (const f of files.sort()) {
    h.update(f + '\0');
    try {
      h.update(readFileSync(join(root, f)));
    } catch {
      h.update('<missing>');
    }
  }
  return h.digest('hex').slice(0, 12);
};

const walk = (dir: string, rel = ''): string[] =>
  readdirSync(join(dir, rel), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === 'reports' && rel === '' ? [] : walk(dir, join(rel, e.name))) : [join(rel, e.name)]));

/** Files of the project that make the base build differ from the head build for a given set of contracts. */
export function contractFiles(projectRoot: string): { dir: string; files: string[] } {
  const perf = join(projectRoot, 'performance');
  const files = existsSync(perf) ? walk(perf).map((f) => join('performance', f)) : [];
  const config = [...CONFIG_FILES, ...E2E_CONFIG_FILES].filter((n) => existsSync(join(projectRoot, n)));
  return { dir: projectRoot, files: [...files, ...config] };
}

/** Fingerprint of the contracts, fixtures and configs that will be copied into the base: part of the base build's cache key. */
export function contractsFingerprint(projectRoot: string): string {
  const { dir, files } = contractFiles(projectRoot);
  return hashFiles(dir, files);
}

/**
 * Fingerprint of perfkit-cli's own build (`toolDist`), which both apps are built with: part of the base build's cache key, so a base
 * built by another perfkit-cli is built again. Run from source, without a build, it's the same for every run.
 */
export function toolFingerprint(toolDist: string): string {
  return existsSync(toolDist) ? hashFiles(toolDist, walk(toolDist)) : 'source';
}

/**
 * Puts the HEAD's contracts into the base project: `performance/` (contracts, generated fixtures; not `reports/`), `perf.config.*` and
 * `e2e.config.*`. The base then builds its app with the head's mock bundle and the same measurements, so only the app code differs.
 */
export function copyContracts(headProject: string, baseProject: string): string[] {
  const perf = join(baseProject, 'performance');
  rmSync(perf, { recursive: true, force: true });
  for (const n of [...CONFIG_FILES, ...E2E_CONFIG_FILES]) rmSync(join(baseProject, n), { force: true });
  const { files } = contractFiles(headProject);
  for (const f of files) {
    mkdirSync(dirname(join(baseProject, f)), { recursive: true });
    cpSync(join(headProject, f), join(baseProject, f));
  }
  return files;
}

const DEP_FILE = /(^|\/)package\.json$|^(yarn\.lock|package-lock\.json|pnpm-lock\.yaml|bun\.lockb?|\.yarnrc\.yml|\.npmrc)$|^\.yarn\/patches\//;

/** Fingerprint of everything that decides what a dependency install produces (manifests, lockfile, patches), read from disk under `root`. */
export function depsFingerprint(root: string): string {
  const files = git(root, ['ls-files', '--cached', '--others', '--exclude-standard']).split('\n').filter((f) => f && DEP_FILE.test(f));
  return hashFiles(root, files);
}

export const installArgvFor = (pm: PackageManager): string[] =>
  ({ yarn: ['yarn', 'install', '--immutable'], npm: ['npm', 'ci'], pnpm: ['pnpm', 'install', '--frozen-lockfile'], bun: ['bun', 'install', '--frozen-lockfile'] })[pm];

/** Ignored `node_modules` directories of the repository (top level of each), relative to its root. */
export function nodeModulesDirs(repoRoot: string): string[] {
  return git(repoRoot, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory'])
    .split('\n')
    .map((l) => l.replace(/\/$/, ''))
    .filter((l) => basename(l) === 'node_modules');
}

export type DepsDeps = {
  run: (argv: string[], cwd: string) => boolean;
  log: (m: string) => void;
};

const defaultRun = (argv: string[], cwd: string): boolean => spawnSync(argv[0], argv.slice(1), { cwd, stdio: 'inherit' }).status === 0;

/**
 * Makes the base worktree runnable. Same dependency manifests and lockfile as the head: clone the head's `node_modules` (copy-on-write on
 * APFS, seconds; workspace links are relative, so they resolve to the worktree's own packages). Otherwise install with the project's
 * package manager from the lockfile. The measuring tool itself (`toolDist`, perfkit-cli's built output) is always the head's. A marker file
 * remembers what was set up, so a reused worktree skips this.
 */
export function prepareDeps(headRepo: string, baseRepo: string, toolDist: string | undefined, deps: Partial<DepsDeps> = {}): 'reused' | 'cloned' | 'installed' {
  const run = deps.run ?? defaultRun;
  const log = deps.log ?? (() => {});
  const want = depsFingerprint(baseRepo);
  const marker = `${baseRepo}.deps`; // beside the worktree, not in it: `git clean` would remove it
  const same = depsFingerprint(headRepo) === want;
  let how: 'reused' | 'cloned' | 'installed' = 'reused';
  const done = existsSync(marker) && readFileSync(marker, 'utf8').trim() === want;
  if (!done) {
    if (same) {
      log('base: cloning the head’s node_modules (same lockfile)…');
      for (const rel of nodeModulesDirs(headRepo)) {
        rmSync(join(baseRepo, rel), { recursive: true, force: true });
        mkdirSync(dirname(join(baseRepo, rel)), { recursive: true });
        cloneDir(join(headRepo, rel), join(baseRepo, rel));
      }
      how = 'cloned';
    } else {
      const argv = installArgvFor(packageManager(baseRepo));
      log(`base: the lockfile differs from the head’s, running \`${argv.join(' ')}\`…`);
      if (!run(argv, baseRepo)) throw new Error(`base: \`${argv.join(' ')}\` failed in ${baseRepo}`);
      how = 'installed';
    }
    writeFileSync(marker, want + '\n');
  }
  if (toolDist && existsSync(toolDist)) {
    const rel = relative(headRepo, toolDist);
    if (!rel.startsWith('..')) {
      rmSync(join(baseRepo, rel), { recursive: true, force: true });
      mkdirSync(dirname(join(baseRepo, rel)), { recursive: true });
      cloneDir(toolDist, join(baseRepo, rel));
    }
  }
  return how;
}

/** Copy-on-write clone on APFS (`cp -c`), an ordinary copy elsewhere. Symlinks are kept as links. */
function cloneDir(from: string, to: string): void {
  const r = spawnSync('cp', ['-cR', from, to], { stdio: 'ignore' });
  if (r.status !== 0) cpSync(from, to, { recursive: true, verbatimSymlinks: true });
}

/** The app of `projectRoot` inside a worktree of the same repository: same path relative to the repository root. */
export const projectInWorktree = (repoRoot: string, projectRoot: string, worktree: string): string => join(worktree, relative(resolve(repoRoot), resolve(projectRoot)));
