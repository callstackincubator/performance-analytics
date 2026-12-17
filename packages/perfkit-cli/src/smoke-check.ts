/**
 * Whether a run proves the setup works on a phone: every planned launch and iteration finished and every metric the test measures has a value.
 * A breached budget is not a setup failure (budgets belong to the phone they were captured on), so it is listed separately.
 */
import type { PerfReport } from './report.ts';

export type SmokeResult = { ok: boolean; problems: string[]; budgetFailures: string[] };
type Measure = PerfReport['measures'][number];

const isBudgetFailure = (r: PerfReport): boolean => r.status === 'failed' && r.error?.startsWith('budgets:') === true;

function measureProblems(report: PerfReport, measure: Measure, launch: number): string[] {
  const where = `${report.title} › ${measure.name} (launch ${launch + 1})`;
  const measured = measure.iterations.filter((i) => i.phase === 'measured' && i.run.pass).length;
  const started = measure.iterations.some((i) => i.displayStart === 'launch');
  // a display only has a value when the test says which event ends it, except an app start's first one; a declared event that never came is a note
  const expected = (metric: string) => metric !== 'fullDisplay' && (metric !== 'initialDisplay' || started);
  const missing = Object.entries(measure.aggregate).filter(([metric, value]) => value?.p50 == null && expected(metric)).map(([metric]) => metric);
  const notes = new Set(measure.iterations.flatMap((i) => i.displayNote ?? []));
  return [
    ...(measured === report.iterations.measured ? [] : [`${where}: ${measured} of ${report.iterations.measured} measured iterations passed`]),
    ...(missing.length ? [`${where}: no value for ${missing.join(', ')}`] : []),
    ...[...notes].map((note) => `${where}: ${note}`),
  ];
}

function reportProblems(report: PerfReport): string[] {
  const runs = report.runs ?? [];
  const planned = report.plannedRuns ?? 1;
  return [
    ...(report.status === 'failed' && !isBudgetFailure(report) ? [`${report.title}: ${report.error ?? 'failed without an error message'}`] : []),
    ...(runs.length === planned ? [] : [`${report.title}: ${runs.length} of ${planned} launches reported`]),
    ...runs.flatMap((run) => (run.measures.length ? run.measures.flatMap((m) => measureProblems(report, m, run.run)) : [`${report.title} (launch ${run.run + 1}): nothing was measured`])),
  ];
}

/** `exitStatus` is the run's own; `expectedTests` is how many tests should have reported. */
export function checkSmoke(reports: PerfReport[], { exitStatus, expectedTests }: { exitStatus: number; expectedTests: number }): SmokeResult {
  const budgetFailures = reports.filter(isBudgetFailure).map((r) => `${r.title}: ${r.error}`);
  const problems = [...(reports.length === expectedTests ? [] : [`${reports.length} of ${expectedTests} tests wrote a report`]), ...reports.flatMap(reportProblems)];
  if (exitStatus !== 0 && !problems.length && !budgetFailures.length) problems.push(`perfkit-cli exited with ${exitStatus} but its reports show no failure`);
  return { ok: problems.length === 0, problems, budgetFailures };
}
