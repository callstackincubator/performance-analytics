/**
 * `perfkit-cli run` runs whole contract files. When a command (`compare`, `budget capture`) selects only some of a file's tests by title, this
 * builds the `--grep` arguments that make the e2e runner run only those.
 *
 * What e2e 0.26's `--grep` does (collect/select.js, cli/title-pattern.js): a JavaScript regular expression, case-sensitive, tested (unanchored)
 * against the test's describe titles and its own title joined by single spaces (`posts posts screen, 100 posts`), the file name excluded.
 * `--grep` can be repeated: a test is kept when ANY pattern matches. A value that starts with `/` is read as `/pattern/flags`.
 * With `--runs n` (n > 1) perfkit-cli registers each test under a `run i/n` describe, which sits between the describes and the test title.
 */
import type { ContractTest } from './manifest.ts';

/** Escapes a title so it matches literally inside a regular expression. */
export const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/**
 * One anchored pattern for a test: `^<describe> <describe> (run i/n )?<title>$`. Anchored at both ends so `open feed` never matches
 * `open feed v2` (nor `v2 open feed`); the optional `run i/n` part is what repeated runs add. It starts with `^`, so e2e never reads it as `/pattern/flags`.
 * `title` is the contract's full title: describe titles and the test's own, joined by ` › `.
 */
export function titlePattern(title: string): string {
  const parts = title.split(' › ');
  const leaf = parts.pop() as string;
  return `^${parts.map((d) => `${escapeRegExp(d)} `).join('')}(?:run \\d+/\\d+ )?${escapeRegExp(leaf)}$`;
}

/**
 * The arguments to add to `perfkit-cli run` so exactly `selected` run: `--grep <pattern>` once per test, or none when no filter is needed.
 * None when every test of every selected file is selected (file names alone, or a filter that matches them all). When one file is partly
 * selected, every selected test of every file gets a pattern, because `--grep` applies to all the files of the run.
 */
export function titleGrepArgs(all: readonly Pick<ContractTest, 'title' | 'file'>[], selected: readonly Pick<ContractTest, 'title' | 'file'>[]): string[] {
  const chosen = new Set(selected);
  const files = new Set(selected.map((t) => t.file));
  const partial = all.some((t) => files.has(t.file) && !chosen.has(t) && !selected.some((s) => s.title === t.title && s.file === t.file));
  if (!partial) return [];
  return [...new Set(selected.map((t) => titlePattern(t.title)))].flatMap((p) => ['--grep', p]);
}
