/**
 * Which tests of one launch of `perfkit-cli compare` measured everything they should have, and running the others again.
 *
 * Each test is judged on its own: a test that lost iterations, crashed or has no report must never be averaged in as if it were whole,
 * but it does not take the tests that measured fine down with it. Only the failed tests run once more; a test that fails again is
 * reported with its error, and the compare decides what that means for it (compare-run.ts).
 */
import type { TestFailure, TestOutcome, TestStatus } from './compare.ts';
import { METRIC_KEYS } from './metrics.ts';
import { measurementError, runsOf, type MeasureRecord, type PerfReport } from './report.ts';

/** Times a test is tried in one launch before it counts as failed there. */
export const LAUNCH_ATTEMPTS = 2;

/** One attempt with tests that failed: `name` is its directory and log under the compare's output, `problems` one per failed test. */
export type FailedAttempt = { name: string; problems: string[] };
export type LaunchResult = { status: number; reports: PerfReport[] };
/** A test that failed every attempt of a launch: why (in the last attempt), and that attempt's name. */
export type FailedTest = { title: string; problem: string; attempt: string };

function measureProblem(m: MeasureRecord): string | undefined {
  const planned = m.planned ? m.planned.warmup + m.planned.measured : undefined;
  if (planned !== undefined && m.iterations.length < planned) return `${m.name}: ${m.iterations.length} of ${planned} iterations ran`;
  if (!m.iterations.some((i) => METRIC_KEYS.some((k) => typeof i.metrics[k] === 'number'))) return `${m.name}: no metric has a value`;
  return undefined;
}

function reportProblem(r: PerfReport): string | undefined {
  const error = measurementError(r);
  if (error) return error;
  const measures = runsOf(r).flatMap((run) => run.measures);
  if (!measures.length) return 'nothing was measured';
  const problems = measures.flatMap((m) => measureProblem(m) ?? []);
  return problems.length ? problems.join('; ') : undefined;
}

/**
 * The tests of `expected` (full titles) that measured everything, and why each other one cannot be used. A breached budget is not a
 * problem: compare ignores budgets. A failing exit status that no report explains is blamed on every test, since none can be trusted.
 */
export function judgeLaunch({ status, reports }: LaunchResult, expected: readonly string[]): { passed: PerfReport[]; failed: Map<string, string> } {
  const passed: PerfReport[] = [];
  const failed = new Map<string, string>();
  for (const title of expected) {
    const report = reports.find((r) => r.title === title);
    const problem = report ? reportProblem(report) : `no report (exit ${status})`;
    if (problem) failed.set(title, problem);
    else passed.push(report!);
  }
  // a failed report here can only be a breached budget, which explains a failing exit status
  if (failed.size || status === 0 || passed.some((r) => r.status !== 'passed')) return { passed, failed };
  return { passed: [], failed: new Map(expected.map((title) => [title, `perfkit-cli run exited with ${status} but its reports show no failure`])) };
}

/**
 * Runs a launch of `expected` (full titles), then only the tests that failed, at most `LAUNCH_ATTEMPTS` attempts in all. `run` gets the
 * attempt's name and the titles to run. `reports` holds every test that measured everything, from whichever attempt; `attempts` the
 * attempts that gave some; `failed` every attempt with failed tests; `failures` the tests that failed every attempt.
 */
export async function launchWithRetry(
  name: string,
  expected: readonly string[],
  deps: { run: (name: string, titles: readonly string[]) => Promise<LaunchResult>; onFailed?: (failed: FailedAttempt, willRetry: boolean) => void },
): Promise<{ reports: PerfReport[]; attempts: string[]; failed: FailedAttempt[]; failures: FailedTest[] }> {
  const reports: PerfReport[] = [];
  const attempts: string[] = [];
  const failed: FailedAttempt[] = [];
  let failures: FailedTest[] = [];
  let titles = expected;
  for (let attempt = 1; attempt <= LAUNCH_ATTEMPTS && titles.length; attempt++) {
    const id = attempt === 1 ? name : `${name}-retry-${attempt - 1}`;
    const judged = judgeLaunch(await deps.run(id, titles), titles);
    if (judged.passed.length) attempts.push(id);
    reports.push(...judged.passed);
    failures = [...judged.failed].map(([title, problem]) => ({ title, problem, attempt: id }));
    titles = failures.map((f) => f.title);
    if (!failures.length) break;
    failed.push({ name: id, problems: failures.map((f) => `${f.title}: ${f.problem}`) });
    deps.onFailed?.(failed[failed.length - 1], attempt < LAUNCH_ATTEMPTS);
  }
  return { reports, attempts, failed, failures };
}

type Side = 'base' | 'head';
/** One launch of a compare: its build, its number on that build, and the tests it ran. */
export type Launch = { side: Side; n: number; ran: readonly string[] };
/** A test that failed every attempt of a launch: why, and the log of the last attempt. */
export type LaunchFailure = { title: string; error: string; log: string };

/** Failed launches of one build that decide a test: no fewer than this, and more than half of that build's launches of it. */
export const FAILED_LAUNCHES_TO_DECIDE = 2;

/** `failed` of `launches` launches of one build is a failure of that build, not a one-off. */
const decides = (failed: number, launches: number): boolean => failed >= FAILED_LAUNCHES_TO_DECIDE && failed * 2 > launches;

type Tracked = { failures: TestFailure[]; launches: Record<Side, number>; status?: TestStatus };

const failedLaunches = (t: Tracked, side: Side): number => t.failures.filter((f) => f.side === side).length;
const failedIn = (t: Tracked, side: Side, n: number): boolean => t.failures.some((f) => f.side === side && f.n === n);

/** How `launch` leaves `t`: decided, or still undecided. */
function decide(t: Tracked, { side, n }: Launch): TestStatus | undefined {
  if (decides(failedLaunches(t, 'base'), t.launches.base)) return 'could-not-run';
  if (decides(failedLaunches(t, 'head'), t.launches.head)) return 'failed-on-head';
  // both builds failed it in one pair: the test itself is broken, whatever the change
  if (side === 'head' && failedIn(t, 'base', n) && failedIn(t, 'head', n)) return 'could-not-run';
  return undefined;
}

/**
 * How each selected test fares over the launches of a compare. One failed launch decides nothing: a device or harness can fail a launch
 * of either build, and a run must not fail on that. A test is decided when one build failed it in at least `FAILED_LAUNCHES_TO_DECIDE`
 * launches and in more than half of its launches of that build: `could-not-run` for the base build (there is nothing to compare it with),
 * else `failed-on-head`. A test that fails on both builds in the same pair is `could-not-run` at once. A decided test runs no more, and
 * none of its samples count. Every other test is `compared`, without the launches it failed.
 */
export function testTracker(titles: readonly string[]) {
  const tests = new Map<string, Tracked>(titles.map((title) => [title, { failures: [], launches: { base: 0, head: 0 } }]));
  return {
    /** The tests the next launch runs, in their order. */
    active: (): string[] => titles.filter((t) => !tests.get(t)!.status),
    /** Records one launch and the tests that failed every attempt of it; returns the tests decided by it. */
    record(launch: Launch, failures: readonly LaunchFailure[]): string[] {
      const { side, n, ran } = launch;
      const undecided = ran.filter((title) => tests.has(title) && !tests.get(title)!.status);
      for (const title of undecided) tests.get(title)!.launches[side]++;
      for (const { title, ...failure } of failures) if (undecided.includes(title)) tests.get(title)!.failures.push({ side, n, ...failure });
      const decided: string[] = [];
      for (const title of undecided) {
        const t = tests.get(title)!;
        t.status = decide(t, launch);
        if (t.status) decided.push(title);
      }
      return decided;
    },
    /**
     * The undecided tests one more failed launch of a build would decide, per build. When the compare's own launches are over, one more
     * launch of that build settles each: later launches would have, had the failure come earlier.
     */
    toConfirm: (): { side: Side; titles: string[] }[] =>
      (['base', 'head'] as const).flatMap((side) => {
        const open = titles.filter((title) => {
          const t = tests.get(title)!;
          const failed = failedLaunches(t, side);
          return !t.status && failed > 0 && decides(failed + 1, t.launches[side] + 1);
        });
        return open.length ? [{ side, titles: open }] : [];
      }),
    outcomes: (): TestOutcome[] => titles.map((title) => {
      const { status, failures } = tests.get(title)!;
      return status ? { title, status, failures } : { title, status: 'compared' };
    }),
  };
}
