import * as nodeModule from 'node:module';

/**
 * perfkit-cli imports the project's TypeScript (perf.config.ts, *.perf.ts) itself. An app's package.json usually has no `"type"`
 * (React Native config files are CommonJS), so Node has to guess each .ts file's format and warns (MODULE_TYPELESS_PACKAGE_JSON)
 * when it finds ESM syntax. These files are always ESM, so a resolve hook says so up front. Only outside node_modules; a no-op on
 * Node versions without `module.registerHooks` (before 22.15 / 23.5), where the warning stays.
 */
let registered = false;

export const isProjectTs = (url: string): boolean => url.startsWith('file:') && /\.ts$/.test(new URL(url).pathname) && !url.includes('/node_modules/');

export function treatProjectTsAsEsm(): void {
  if (registered) return;
  const registerHooks = (nodeModule as { registerHooks?: (hooks: { resolve: ResolveHook }) => unknown }).registerHooks;
  if (typeof registerHooks !== 'function') return;
  registerHooks({
    resolve(specifier, context, next) {
      const r = next(specifier, context);
      return isProjectTs(r.url) && (r.format === undefined || r.format === null || r.format === 'typescript') ? { ...r, format: 'module-typescript' } : r;
    },
  });
  registered = true;
}

type ResolveResult = { url: string; format?: string | null; shortCircuit?: boolean };
type ResolveHook = (specifier: string, context: unknown, next: (specifier: string, context: unknown) => ResolveResult) => ResolveResult;
