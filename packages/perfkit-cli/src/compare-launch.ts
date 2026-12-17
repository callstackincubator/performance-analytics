/**
 * Whether one launch of `perfkit-cli compare` measured everything it should have, and running it again when it did not.
 *
 * A launch that lost a test or some iterations must never be averaged in as if it were whole: the verdict would rest on the part that
 * happened to work. It is thrown away, run once more, and reported; when the second attempt fails too, the compare stops.
 */
import { METRIC_KEYS } from './metrics.ts';
import { measurementError, runsOf, type MeasureRecord, type PerfReport } from './report.ts';

/** Times one launch is tried before the compare gives up. */
export const LAUNCH_ATTEMPTS = 2;

/** One thrown-away attempt. `name` is its directory and log under the compare's output. */
export type FailedAttempt = { name: string; problems: string[] };
export type LaunchResult = { status: number; reports: PerfReport[] };

function measureProblems(title: string, m: MeasureRecord): string[] {
  const where = `${title} › ${m.name}`;
  const planned = m.planned ? m.planned.warmup + m.planned.measured : undefined;
  if (planned !== undefined && m.iterations.length < planned) return [`${where}: ${m.iterations.length} of ${planned} iterations ran`];
  if (!m.iterations.some((i) => METRIC_KEYS.some((k) => typeof i.metrics[k] === 'number'))) return [`${where}: no metric has a value`];
  return [];
}

function reportProblems(r: PerfReport): string[] {
  const error = measurementError(r);
  if (error) return [`${r.title}: ${error}`];
  const measures = runsOf(r).flatMap((run) => run.measures);
  return measures.length ? measures.flatMap((m) => measureProblems(r.title, m)) : [`${r.title}: nothing was measured`];
}

/** Why a launch cannot be used; empty when every test of `expected` (full titles) measured everything. A breached budget is not a problem: compare ignores budgets. */
export function launchProblems({ status, reports }: LaunchResult, expected: readonly string[]): string[] {
  const missing = expected.filter((t) => !reports.some((r) => r.title === t)).map((t) => `${t}: no report (exit ${status})`);
  const problems = [...missing, ...reports.flatMap(reportProblems)];
  if (!problems.length && status !== 0 && reports.every((r) => r.status === 'passed')) return [`perfkit-cli run exited with ${status} but its reports show no failure`];
  return problems;
}

/** Runs a launch until it measured everything, at most `LAUNCH_ATTEMPTS` times. `reports` is undefined when every attempt failed. */
export async function launchWithRetry(
  name: string,
  expected: readonly string[],
  deps: { run: (name: string) => Promise<LaunchResult>; onFailed?: (failed: FailedAttempt, willRetry: boolean) => void },
): Promise<{ name: string; reports?: PerfReport[]; failed: FailedAttempt[] }> {
  const failed: FailedAttempt[] = [];
  for (let attempt = 1; attempt <= LAUNCH_ATTEMPTS; attempt++) {
    const id = attempt === 1 ? name : `${name}-retry-${attempt - 1}`;
    const result = await deps.run(id);
    const problems = launchProblems(result, expected);
    if (!problems.length) return { name: id, reports: result.reports, failed };
    failed.push({ name: id, problems });
    deps.onFailed?.(failed[failed.length - 1], attempt < LAUNCH_ATTEMPTS);
  }
  return { name, failed };
}
