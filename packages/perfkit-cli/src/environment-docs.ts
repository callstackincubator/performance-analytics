/** Generated docs from the capability table: pure text rewriters used by scripts/sync-env-docs.ts and checked by tests. */
import { PLAN_OPTIONS, readmeTable, tsdocLines, type PlanOption } from './environment-capabilities.ts';

export const README_START = '<!-- env-capabilities:start (generated: node scripts/sync-env-docs.ts) -->';
export const README_END = '<!-- env-capabilities:end -->';

/** README with the table between the markers regenerated. Throws when the markers are missing. */
export function syncReadme(readme: string): string {
  const a = readme.indexOf(README_START);
  const b = readme.indexOf(README_END);
  if (a < 0 || b < a) throw new Error('README.md: env-capabilities markers not found');
  return `${readme.slice(0, a)}${README_START}\n${readmeTable()}\n${readme.slice(b)}`;
}

/** Locates an `EnvironmentConfig` option's TSDoc block plus its declaration line. */
function blockOf(src: string, option: PlanOption): { start: number; end: number } | undefined {
  const m = new RegExp(`^  /\\*\\*[^\\n]*(?:\\n   \\*[^\\n]*)*\\n  ${option}\\?:`, 'm').exec(src);
  return m ? { start: m.index, end: m.index + m[0].length } : undefined;
}

/** environment.ts with every option's `▸` lines regenerated (the last one closes the comment). Throws when an option's block has none. */
export function syncEnvironmentSource(src: string): string {
  let out = src;
  for (const option of PLAN_OPTIONS) {
    const blk = blockOf(out, option);
    if (!blk) throw new Error(`environment.ts: no TSDoc block for ${option}`);
    const text = out.slice(blk.start, blk.end);
    const lines = text.split('\n');
    const keep = lines.filter((l) => !l.includes('▸')).map((l) => l.replace(/ \*\/$/, ''));
    const head = keep.slice(0, -1); // up to the last TSDoc line
    const decl = keep[keep.length - 1];
    const gen = tsdocLines(option).map((l) => `  ${l.replace(/^ /, ' ')}`);
    gen[gen.length - 1] += ' */';
    out = out.slice(0, blk.start) + [...head, ...gen, decl].join('\n') + out.slice(blk.end);
  }
  return out;
}
