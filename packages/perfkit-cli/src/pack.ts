/**
 * `perfkit-cli pack`: everything another machine needs to measure this project on a phone, in one folder:
 *
 *   app.apk     the app a device service installs first
 *   tests.zip   the app(s), the contracts with their mocks, this perfkit-cli, and a lockfile for the npm packages they use
 *   pack.json   what is in there (PackInfo)
 *
 * To run it: unpack `tests.zip`, then `npm ci` and `npm start -- --device <serial> --out <dir>` (pack-run.ts). Nothing in it belongs to one
 * device service, and the app's source stays here: mocks are checked now and shipped with their identity (packed-mocks.ts).
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PackArgs } from './args.ts';
import { CONFIG_FILES, loadPerfConfig } from './build.ts';
import { CompareError, describeSide } from './compare.ts';
import { artifactExists, type Artifact } from './compare-device.ts';
import { appSource, gitSource, type CompareSource, type Side } from './compare-source.ts';
import { compareTarget } from './compare-run.ts';
import { colorFor, painter, progress, stepLine } from './compare-ui.ts';
import { E2E_CONFIG_FILES } from './e2e-config.ts';
import { loadMock, prepareMock } from './fixtures.ts';
import { ownVersion } from './init.ts';
import { contractsProblem } from './kept-build.ts';
import { filterContracts, loadAllContracts, MANIFEST_FILE, mocksHash, readManifest, type BuildManifest, type ContractTest } from './manifest.ts';
import { filesToPack } from './pack-files.ts';
import { PACKED_MOCKS_FILE, packedMockKey, type PackedMocks } from './packed-mocks.ts';
import { contractFiles } from './startup-contract.ts';

export const PACK_FILE = '.perf/pack.json';
export const PACK_DIR = '.perf/pack';

export type PackedSide = { ref: string; sha: string; app?: true; dirty?: boolean };
export type PackInfo = {
  schema: 1;
  /** `compare`: both builds, for a verdict. `smoke`: one, to see that every metric comes back. */
  kind: 'compare' | 'smoke';
  platform: 'android';
  appId: string;
  perfkitCli: string;
  /** Absent for a smoke test. */
  base?: PackedSide;
  head: PackedSide;
  tests: string[];
};

const OWN_PACKAGE = 'perfkit-cli';
/** What perfkit-cli runs on; the contracts' own imports come on top. */
const RUNNER_PACKAGES = ['e2e', '@e2e-dev/core', '@e2e-dev/mobile'];
const ownRoot = fileURLToPath(new URL('..', import.meta.url));

export type Exec = (cmd: string, args: string[], cwd: string) => void;
const exec: Exec = (cmd, args, cwd) => {
  try {
    execFileSync(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
  } catch (e) {
    const { code, stderr, stdout } = e as { code?: string; stderr?: string; stdout?: string };
    throw new CompareError(code === 'ENOENT' ? `\`${cmd}\` is needed to make the test package, and it is not installed` : `\`${cmd} ${args.join(' ')}\` failed:\n${(stderr || stdout || '').trim().slice(-1500)}`);
  }
};

const writeJson = (file: string, value: unknown): void => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
};

/** This perfkit-cli as npm would install it: its published files, without what only its own repository needs. */
function stageOwnPackage(to: string): void {
  const { files, scripts: _scripts, devDependencies: _dev, ...manifest } = JSON.parse(readFileSync(join(ownRoot, 'package.json'), 'utf8'));
  writeJson(join(to, 'package.json'), manifest);
  for (const name of files as string[]) cpSync(join(ownRoot, name), join(to, name), { recursive: true });
}

const packedMocks = (root: string, tests: ContractTest[]): PackedMocks =>
  Object.fromEntries(tests.flatMap((t) => Object.entries(t.mocks).map(([route, spec]) => {
    const { input, hash } = prepareMock(route, spec, root);
    return [packedMockKey(route, spec), { input, hash }];
  })));

export type Stage = { root: string; info: PackInfo; contracts: ContractTest[]; apps: Partial<Record<Side, Artifact>>; dir: string };

/** Lays the package out in `dir`. */
export async function stagePackage({ root, info, contracts, apps, dir }: Stage, run: Exec = exec): Promise<void> {
  const wanted = new Set(contracts.map((t) => t.file));
  const configs = [...CONFIG_FILES, ...E2E_CONFIG_FILES].map((name) => join(root, name)).filter((f) => artifactExists({ platform: 'android', paths: [f] }));
  const contractPaths = (await contractFiles(root)).filter((f) => wanted.has(f.split(/[\\/]/).pop()));
  const { files, packages } = filesToPack(root, [...configs, ...contractPaths], { always: RUNNER_PACKAGES, own: OWN_PACKAGE });
  const fixtures = contracts.flatMap((t) => Object.entries(t.mocks).map(([route, spec]) => loadMock(route, spec, root).file));
  for (const file of new Set([...files, ...fixtures])) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    copyFileSync(join(root, file), join(dir, file));
  }

  const manifest: BuildManifest = { version: 1, builtAt: new Date().toISOString(), tests: contracts.map((t) => ({ id: t.title, ...(t.file ? { file: t.file } : {}), mocksHash: mocksHash(t.mocks, root, t.unmocked) })), filters: [], builds: {} };
  writeJson(join(dir, MANIFEST_FILE), manifest);
  writeJson(join(dir, PACKED_MOCKS_FILE), packedMocks(root, contracts));
  writeJson(join(dir, PACK_FILE), info);
  for (const [side, app] of Object.entries(apps)) {
    mkdirSync(join(dir, 'apps'), { recursive: true });
    copyFileSync(app.paths[0], join(dir, 'apps', `${side}.apk`));
  }

  // how the project's own .ts files are read depends on its module type
  const { type } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { type?: string };
  writeJson(join(dir, 'package.json'), {
    name: 'perfkit-test-package',
    version: '0.0.0',
    private: true,
    ...(type ? { type } : {}),
    scripts: { start: 'perfkit-cli packed' },
    dependencies: { ...packages, [OWN_PACKAGE]: `file:${OWN_PACKAGE}` },
  });
  // perfkit-cli is installed as a copy, as from npm: linked, it would not find the packages next to it
  writeFileSync(join(dir, '.npmrc'), 'install-links=true\nfund=false\naudit=false\n');
  stageOwnPackage(join(dir, OWN_PACKAGE));
  run('npm', ['install', '--package-lock-only', '--ignore-scripts', '--loglevel=error'], dir);
}

const oneApk = (side: Side, { paths }: Artifact): void => {
  if (paths.length !== 1) throw new CompareError(`the ${side} build has ${paths.length} split APKs; only a single APK can be packed (build it with --no-device, or turn splits off for perf builds)`);
};

/** The commits by name, so reports on the other machine do not talk about files in a package. */
const packedSide = (source: CompareSource, side: Side): PackedSide => ({ ...source[side], ...(side === 'head' && source.head.dirty ? { dirty: true } : {}) });

async function packComparison(root: string, args: PackArgs, contracts: ContractTest[], filters: string[], ui: ReturnType<typeof progress>, logs: string): Promise<Pick<Stage, 'info' | 'apps'>> {
  const source = args.apps ? appSource(root, args.apps) : gitSource(root, args, (await loadPerfConfig(root))?.compare?.base);
  const { appId } = compareTarget(root, args.platform, source);
  for (const side of ['base', 'head'] as const) ui.line(stepLine('skip', `${side} ${describeSide(source[side])}`, ui.paint));
  for (const w of source.warnings) ui.line(stepLine('warn', w, ui.paint));
  try {
    const apps = await source.prepare({ platform: 'android', device: undefined, appId, contracts, filters, out: logs, ui });
    for (const side of ['base', 'head'] as const) oneApk(side, apps[side]);
    return { info: { schema: 1, kind: 'compare', platform: 'android', appId, perfkitCli: ownVersion(), base: packedSide(source, 'base'), head: packedSide(source, 'head'), tests: contracts.map((t) => t.title) }, apps };
  } finally {
    source.cleanup();
  }
}

/** The last Android perf build, on its own. */
function packSmoke(root: string, contracts: ContractTest[]): Pick<Stage, 'info' | 'apps'> {
  const record = readManifest(root)?.builds?.android;
  const paths = record?.kept?.map((p) => join(root, p)) ?? [];
  if (!record || !artifactExists({ platform: 'android', paths })) throw new CompareError(`there is no Android perf build to pack${record?.keptError ? ` (${record.keptError})` : ''}: run perfkit-cli build android --no-device`);
  const problem = contractsProblem(root, contracts, record);
  if (problem) throw new CompareError(`the last Android perf build does not match the contracts.\n${problem}`);
  const app: Artifact = { platform: 'android', paths };
  oneApk('head', app);
  return { info: { schema: 1, kind: 'smoke', platform: 'android', appId: record.appId, perfkitCli: ownVersion(), head: { ref: `build of ${record.builtAt}`, sha: record.id }, tests: contracts.map((t) => t.title) }, apps: { head: app } };
}

/** Builds (unless given finished apps), packs, and returns what was written. */
export async function runPack(args: PackArgs, root: string, run: Exec = exec): Promise<{ out: string; info: PackInfo }> {
  const ui = progress(process.stderr, painter(colorFor(process.stderr, false)), true);
  const out = resolve(args.out ?? join(root, PACK_DIR));
  const all = await loadAllContracts(root);
  delete process.env.PERF_COLLECT_ONLY;
  // the other machine runs the files it gets, so every test of a chosen file is built and packed
  const filters = args.filters.length ? [...new Set(filterContracts(all, args.filters).flatMap((t) => t.file ?? []))] : [];
  const contracts = filterContracts(all, filters);
  if (!contracts.length) throw new CompareError('no perf contracts to pack (performance/*.perf.ts)');
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  // a contract that cannot run elsewhere is refused before the builds, which take minutes
  const { info, apps } = args.smoke ? packSmoke(root, contracts) : await packComparison(root, args, contracts, filters, ui, join(out, 'logs'));

  // outside the project: the app's own tools would pick up a second copy of its files
  const dir = mkdtempSync(join(tmpdir(), 'perfkit-pack-'));
  try {
    ui.running(stepLine('skip', 'packing the tests …', ui.paint));
    await stagePackage({ root, info, contracts, apps, dir }, run);
    run('zip', ['-q', '-r', '-n', '.apk', join(out, 'tests.zip'), '.'], dir); // an APK is compressed already
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  copyFileSync(apps.head!.paths[0], join(out, 'app.apk'));
  writeJson(join(out, 'pack.json'), info);
  ui.line(stepLine(true, `packed ${contracts.length} test${contracts.length === 1 ? '' : 's'}`, ui.paint, { detail: out }));
  return { out, info };
}
