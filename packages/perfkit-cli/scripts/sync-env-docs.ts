/**
 * Rewrites the generated parts of the docs from the capability table (src/environment-capabilities.ts):
 * the README table between the env-capabilities markers, and the `▸` lines in each EnvironmentConfig TSDoc block.
 * `node scripts/sync-env-docs.ts`; environment-capabilities.test.ts fails when they are out of date.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { syncEnvironmentSource, syncReadme } from '../src/environment-docs.ts';

const at = (p: string) => fileURLToPath(new URL(p, import.meta.url));
for (const [path, sync] of [['../README.md', syncReadme], ['../src/environment.ts', syncEnvironmentSource]] as const) {
  const file = at(path);
  const before = readFileSync(file, 'utf8');
  const after = sync(before);
  if (after !== before) writeFileSync(file, after);
  console.log(`${path}: ${after === before ? 'up to date' : 'updated'}`);
}
