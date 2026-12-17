/**
 * Which project files and npm packages the contracts need to run on another machine: `e2e.config.*`, `perf.config.*`, the contracts, and
 * whatever those import, followed file by file. The app's own source only comes along when a contract imports it.
 */
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { stripComments } from './project.ts';

export type PackedFiles = { /** Relative to the project root, sorted. */ files: string[]; /** npm package → the exact version installed here, sorted by name. */ packages: Record<string, string> };

const IMPORTS = /\b(?:import|export)\s*(\btype\s+)?(?:[\w$*\s{},]+?\s*from\s*)?(["'])([^"'\n]+)\2|\b(?:import|require)\s*\(\s*(["'])([^"'\n]+)\4\s*\)/g;

/** Module specifiers a source loads at run time (type-only imports are erased). */
export function importsOf(source: string): string[] {
  const found = [...stripComments(source).matchAll(IMPORTS)].filter((m) => !m[1]).map((m) => m[3] ?? m[5]);
  return [...new Set(found)];
}

const EXTENSIONS = ['', '.ts', '.tsx', '.mts', '.js', '.mjs', '.cjs', '.json', '/index.ts', '/index.tsx', '/index.js'];
const isFile = (path: string) => statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;

function localFile(root: string, from: string, specifier: string): string {
  const base = resolve(dirname(from), specifier);
  const file = EXTENSIONS.map((e) => base + e).find(isFile);
  if (!file) throw new Error(`${relative(root, from)} imports '${specifier}', which is not a file`);
  if (relative(root, file).startsWith('..')) throw new Error(`${relative(root, from)} imports '${specifier}' from outside the project: a test package can only hold files of the project`);
  return file;
}

const packageName = (specifier: string): string => specifier.split('/').slice(0, specifier.startsWith('@') ? 2 : 1).join('/');

type Manifest = { version: string; dependencies?: Record<string, string>; devDependencies?: Record<string, string>; peerDependencies?: Record<string, string> };
const readManifest = (file: string): Manifest => JSON.parse(readFileSync(file, 'utf8')) as Manifest;

/** The manifest of the installed `name` as `from` sees it. */
function installed(root: string, from: string, name: string): Manifest {
  for (let dir = dirname(from); ; dir = dirname(dir)) {
    const manifest = join(dir, 'node_modules', name, 'package.json');
    if (existsSync(manifest)) {
      if (!realpathSync(manifest).split(/[\\/]/).includes('node_modules')) throw new Error(`${relative(root, from)} imports '${name}', a package of this repository: it is not on npm, so the machine that runs the tests cannot install it`);
      return readManifest(manifest);
    }
    if (dirname(dir) === dir) throw new Error(`${relative(root, from)} imports '${name}', which is not installed`);
  }
}

/** `entries`: absolute paths to start from. `always`: packages needed whether or not a file imports them. `own`: the package that is shipped instead of installed. */
export function filesToPack(root: string, entries: string[], { always, own }: { always: string[]; own: string }): PackedFiles {
  const files = new Set<string>();
  const packages = new Map<string, string>();
  const project = readManifest(join(root, 'package.json'));
  const declared = { ...project.dependencies, ...project.devDependencies };
  const add = (from: string, name: string): void => {
    if (name === own || packages.has(name)) return;
    const { version, peerDependencies = {} } = installed(root, from, name);
    packages.set(name, version);
    // npm leaves out optional peers, so what this project added for a package has to be named (the model provider of its e2e config, say)
    for (const peer of Object.keys(peerDependencies)) if (peer in declared) add(join(root, 'package.json'), peer);
  };
  const visit = (file: string): void => {
    if (files.has(file)) return;
    files.add(file);
    if (file.endsWith('.json')) return;
    for (const specifier of importsOf(readFileSync(file, 'utf8'))) {
      if (specifier.startsWith('.')) visit(localFile(root, file, specifier));
      else if (!specifier.startsWith('node:') && !builtinModules.includes(specifier)) add(file, packageName(specifier));
    }
  };
  entries.forEach(visit);
  for (const name of always) add(join(root, 'package.json'), name);
  return { files: [...files].map((f) => relative(root, f)).sort(), packages: Object.fromEntries([...packages].sort(([a], [b]) => (a < b ? -1 : 1))) };
}
