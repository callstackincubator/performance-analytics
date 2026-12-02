/** A test's full title (describe titles + own title) and the contract file it lives in. */
type Titled = { title: string; file?: string };

/** Thrown when two tests share a full title; `message` is the whole developer-facing text. */
export class DuplicateTitlesError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DuplicateTitlesError';
  }
}

/**
 * Full titles are the identity everywhere downstream: e2e `--grep` patterns (which cannot see file names) and reports are matched by
 * them. Returns the error message when two tests share a title (exact comparison, same file or not), or undefined when all are unique.
 */
export function duplicateTitlesProblem(tests: readonly Titled[]): string | undefined {
  const byTitle = new Map<string, string[]>();
  for (const t of tests) byTitle.set(t.title, [...(byTitle.get(t.title) ?? []), t.file ?? 'unknown file']);
  const dups = [...byTitle].filter(([, files]) => files.length > 1);
  if (!dups.length) return undefined;
  const lines = dups.map(([title, files]) => {
    const counts = new Map<string, number>();
    for (const f of files) counts.set(f, (counts.get(f) ?? 0) + 1);
    const where = [...counts].map(([f, n]) => (n > 1 ? `${f} (${n} times)` : f)).join(', ');
    return `  - "${title}"\n    in: ${where}`;
  });
  return (
    `${dups.length} perf test title${dups.length === 1 ? ' is' : 's are'} used more than once:\n${lines.join('\n')}\n` +
    `A test's full title (its perf.describe titles plus its own title) must be unique across performance/: runs select tests by it and reports are matched by it.\n` +
    `Rename one of them, or wrap it in a different perf.describe. (A loop that calls perf() with the same title counts: put the loop variable in the title.)`
  );
}

/** Throws a `DuplicateTitlesError` when `duplicateTitlesProblem` finds one. */
export function assertUniqueTitles(tests: readonly Titled[]): void {
  const problem = duplicateTitlesProblem(tests);
  if (problem) throw new DuplicateTitlesError(problem);
}
