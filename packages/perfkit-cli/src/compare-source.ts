/**
 * Where the two builds of `perfkit-cli compare` come from. The launches, the verdict and the reports are the same for both sources:
 * - git (default): the base commit in a worktree and the working tree, both built here with the head's contracts;
 * - apps (`--base-app`, `--head-app`): two finished builds given as files. Needs no git repository, no app sources and no build tools.
 */
import { copyFileSync, existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { AppPaths, CompareArgs } from './args.ts';
import { CompareError, type SideInfo } from './compare.ts';
import { appArtifact, artifactDir, artifactExists, artifactHash, captureInstalled, copyArtifact, type Artifact, type CompareDevice } from './compare-device.ts';
import { contractsFingerprint, copyContracts, ensureWorktree, headInfo, prepareDeps, projectInWorktree, removeWorktree, repoRootOf, resolveBase, toolFingerprint, worktreeDir, type HeadInfo } from './compare-git.ts';
import { stepLine, type Progress } from './compare-ui.ts';
import { forgetInstalled } from './kept-build.ts';
import { mocksProblem, readManifest, unbundledProblem, type ContractTest } from './manifest.ts';
import { runCli, tail } from './run-child.ts';

export type Side = 'base' | 'head';

/** What a source needs to produce the two builds. `device`: undefined when they are only made here and measured elsewhere. `out`: the directory of the build logs. */
export type PrepareContext = { platform: 'ios' | 'android'; device: CompareDevice | undefined; appId: string; contracts: ContractTest[]; filters: string[]; out: string; ui: Progress };

export type CompareSource = {
  base: SideInfo;
  head: SideInfo & { dirty: boolean };
  /** Known only when the builds themselves say it (an `.apk`, an `.app`). */
  platform?: 'ios' | 'android';
  /** Anything about the two builds that weakens the comparison. */
  warnings: string[];
  prepare(ctx: PrepareContext): Promise<Record<Side, Artifact>>;
  cleanup(): void;
};

type BuildStep = { label: Side; project: string; worktree?: { head: string; base: string }; saveTo: string };

/** perfkit-cli's built output: both sides are built with it. */
const TOOL_DIST = resolve(dirname(new URL(import.meta.url).pathname), '..', 'dist');

/** Builds one side (a `perfkit-cli build` child, as the user would run it) and saves the app it made. */
async function buildAndCapture({ label, project, worktree, saveTo }: BuildStep, { platform, device, appId, filters, out, ui }: PrepareContext): Promise<Artifact> {
  const logFile = join(out, `build-${label}.log`);
  ui.running(stepLine('skip', `building ${label} …`, ui.paint, { detail: logFile }));
  const since = Date.now();
  const status = await runCli(['build', platform, ...filters, ...(device ? ['--device', device.id] : ['--no-device'])], { cwd: project, logFile, worktree });
  ui.line(stepLine(status === 0, `${label} build`, ui.paint, { ms: Date.now() - since, detail: logFile }));
  if (status !== 0) throw new CompareError(`building ${label} failed (exit ${status}); last lines of ${logFile}:\n${tail(logFile)}`);
  if (device) return captureInstalled(device, appId, saveTo, since);
  const kept = readManifest(project)?.builds?.[platform]?.kept ?? [];
  return copyArtifact({ platform, paths: kept.map((p) => join(project, p)) }, saveTo);
}

function requirePerfkitSetup(baseProject: string, worktree: string, ref: string): void {
  const pkg = (() => {
    try {
      return JSON.parse(readFileSync(join(baseProject, 'package.json'), 'utf8')) as Record<string, Record<string, string> | undefined>;
    } catch {
      return undefined;
    }
  })();
  if (pkg?.dependencies?.['perfkit-cli'] || pkg?.devDependencies?.['perfkit-cli']) return;
  throw new CompareError(`the base (${ref}) has no perfkit-cli setup in ${baseProject.slice(worktree.length + 1) || '.'}/package.json: compare measures the app code of both commits with the head's contracts, but the base app needs the perfkit wiring (perfkit-cli init) to run them. Use a --base that has it.`);
}

/**
 * Where the base build of a commit is cached, by commit: one per commit, contracts, perfkit-cli build and platform, and whether it was taken
 * from a device. The fingerprints are of `projectRoot`'s contracts, which the base is built with, and are read once.
 */
export function baseBuildDirs(cacheRoot: string, projectRoot: string, platform: 'ios' | 'android', onDevice: boolean, toolDist = TOOL_DIST): (sha: string) => string {
  const rest = `${contractsFingerprint(projectRoot)}-${toolFingerprint(toolDist)}-${platform}${onDevice ? '' : '-any'}`;
  return (sha) => artifactDir(cacheRoot, `${sha.slice(0, 9)}-${rest}`);
}

/**
 * Caches the head build as the base build of its commit (`--cache-head`), in `dir`, from `baseBuildDirs`. Not when the working tree has
 * changes: the build is then not that commit's. Returns the cached copy, or undefined when it was not cached.
 */
export function cacheHeadAsBase(head: HeadInfo, build: Artifact, dir: string): Artifact | undefined {
  return head.dirty ? undefined : copyArtifact(build, dir);
}

/** The base commit against the working tree as it is. */
export function gitSource(root: string, args: Pick<CompareArgs, 'base' | 'rebuild' | 'cleanup' | 'cacheHead'>, configuredBase: string | undefined): CompareSource {
  const repo = repoRootOf(root);
  const head = headInfo(repo);
  const base = (() => {
    try {
      return resolveBase(repo, args.base ?? configuredBase);
    } catch (e) {
      throw new CompareError((e as Error).message);
    }
  })();
  if (base.sha === head.sha && !head.dirty) throw new CompareError(`base ${base.ref} is the checked-out commit and the working tree is clean: nothing to compare. Pass --base <older ref>, or make a change.`);
  const wt = worktreeDir(repo, base.sha);
  const cacheRoot = dirname(wt);
  let baseDir: string | undefined;

  return {
    base,
    head,
    warnings: [],
    async prepare(ctx) {
      const { platform, ui } = ctx;
      // 1. base worktree with the head's contracts
      ensureWorktree(repo, base.sha, wt);
      const baseProject = projectInWorktree(repo, root, wt);
      requirePerfkitSetup(baseProject, wt, base.ref);
      copyContracts(root, baseProject);
      // the app's own untracked env file (API keys the app reads at startup) is part of what makes the head build run; the base needs the same
      if (existsSync(join(root, '.env'))) copyFileSync(join(root, '.env'), join(baseProject, '.env'));
      ui.running(stepLine('skip', 'base dependencies …', ui.paint));
      ui.line(stepLine(true, `base dependencies: ${prepareDeps(repo, wt, TOOL_DIST)}`, ui.paint));

      // 2. head build, captured
      const headArt = await buildAndCapture({ label: 'head', project: root, saveTo: join(cacheRoot, 'artifacts', `head-${platform}`) }, ctx);
      const builtDir = baseBuildDirs(cacheRoot, root, platform, ctx.device !== undefined);
      if (args.cacheHead) {
        const cachedHead = cacheHeadAsBase(head, headArt, builtDir(head.sha));
        ui.line(cachedHead
          ? stepLine(true, 'head build cached as the base build of its commit', ui.paint, { detail: head.sha.slice(0, 9) })
          : stepLine('skip', 'head build not cached', ui.paint, { detail: 'the working tree has changes, so it is not the build of a commit' }));
      }

      // 3. base build, cached per commit + contracts + perfkit-cli build + platform
      baseDir = builtDir(base.sha);
      const cached: Artifact = { platform, paths: existsSync(baseDir) ? readdirSync(baseDir).map((f) => join(baseDir!, f)) : [] };
      if (!args.rebuild && artifactExists(cached)) {
        ui.line(stepLine('skip', 'base build cached', ui.paint, { detail: 'same commit, contracts and perfkit-cli; --rebuild to redo it' }));
        return { base: cached, head: headArt };
      }
      return { base: await buildAndCapture({ label: 'base', project: baseProject, worktree: { head: repo, base: wt }, saveTo: baseDir }, ctx), head: headArt };
    },
    cleanup() {
      if (!args.cleanup) return;
      removeWorktree(repo, wt);
      if (baseDir) rmSync(baseDir, { recursive: true, force: true });
    },
  };
}

/** Two finished builds. Both must come from `perfkit-cli build` with this project's contracts, which `.perf/build-manifest.json` records. */
export function appSource(root: string, paths: AppPaths, cwd = process.cwd()): CompareSource {
  const load = (side: Side) => {
    try {
      const artifact = appArtifact(resolve(cwd, paths[side]));
      const hash = artifactHash(artifact);
      return { artifact, hash, info: paths.builtFrom?.[side] ?? { ref: paths[side], sha: hash, app: true as const } };
    } catch (e) {
      throw new CompareError(`--${side}-app: ${(e as Error).message}`);
    }
  };
  const base = load('base');
  const head = load('head');
  const { platform } = base.artifact;
  if (head.artifact.platform !== platform) throw new CompareError(`--base-app is an ${platform} build and --head-app an ${head.artifact.platform} one: compare needs two builds for the same platform`);

  return {
    base: base.info,
    head: { ...head.info, dirty: head.info.dirty ?? false },
    platform,
    warnings: base.hash === head.hash ? ['base and head are the same app: any difference is measurement noise'] : [],
    async prepare({ device, contracts }) {
      const manifest = readManifest(root);
      const problem = unbundledProblem(contracts.map((t) => t.title), manifest) ?? mocksProblem(root, contracts, manifest);
      if (problem) throw new CompareError(`--base-app and --head-app must be built with this project's contracts, and its build record (.perf/build-manifest.json) does not match them.\n${problem}`);
      // the device ends up with the head app, which is not the project's own kept build
      if (device) forgetInstalled(root, platform, device.id);
      return { base: base.artifact, head: head.artifact };
    },
    cleanup() {},
  };
}
