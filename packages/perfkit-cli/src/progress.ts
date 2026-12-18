/**
 * Live progress of `perfkit-cli compare`, for a service that wants to show it while the comparison runs (a device service's host, say).
 *
 * - `PERFKIT_PROGRESS_URL` turns it on; each change POSTs the whole state there as JSON, with `PERFKIT_PROGRESS_TOKEN` as a bearer token.
 * - Best effort: nothing waits for a request, a request is given up after a few seconds, failures are dropped, and while one is in flight
 *   later changes wait to go as one. Each request carries the whole state and a growing `seq`, so a lost or late one does no harm.
 * - Which test runs is only known inside the `perfkit-cli run` child of each launch: its perf fixture appends a line to
 *   `PERFKIT_PROGRESS_FILE` as each test starts and ends (`noteTest`), and the comparison reads that file while the child runs
 *   (`followTests`). Without a progress URL there is no file, and the fixture writes nothing.
 */
import { appendFileSync, closeSync, openSync, readSync } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';
import type { TestStatus } from './compare.ts';
import type { Side } from './compare-source.ts';

/** What the service gets. Bump `schema` on a change it has to tell apart. */
export type ProgressState = {
  schema: 1;
  /** Counts up with every request this comparison sends: an older one arriving late is stale. */
  seq: number;
  /** `starting` until the first launch. */
  phase: 'starting' | 'testing';
  /** The launch on the device. `of` is the launches each build gets, null when the comparison decides when to stop. `retry` counts its reruns. */
  launch: { side: Side; n: number; of: number | null; retry: number } | null;
  /** The tests running now, by full title, in the order they started: more than one when the project runs tests in parallel (`workers`). */
  running: string[];
  /** Per test: the launches of each build that measured it, and how it ended when it runs no more. */
  tests: Record<string, { base: number; head: number; status?: Exclude<TestStatus, 'compared'> }>;
};

/** Gives up on a request after this, so a service that doesn't answer never holds more than one. */
const REQUEST_MS = 3_000;

export type Post = (url: string, init: RequestInit) => Promise<unknown>;

export type Progress = ReturnType<typeof createProgress>;

/** The comparison's progress reporter, or null when no `PERFKIT_PROGRESS_URL` asks for one. */
export function progressFromEnv(env: NodeJS.ProcessEnv = process.env, post: Post = fetch): Progress | null {
  const url = env.PERFKIT_PROGRESS_URL;
  return url ? createProgress(url, env.PERFKIT_PROGRESS_TOKEN, post) : null;
}

export function createProgress(url: string, token: string | undefined, post: Post) {
  const state: ProgressState = { schema: 1, seq: 0, phase: 'starting', launch: null, running: [], tests: {} };
  let inFlight = false;
  let changed = false;
  let closed = false;
  const headers = { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) };

  const send = (): void => {
    if (closed) return;
    if (inFlight) {
      changed = true;
      return;
    }
    inFlight = true;
    changed = false;
    state.seq++;
    post(url, { method: 'POST', headers, body: JSON.stringify(state), signal: AbortSignal.timeout(REQUEST_MS) })
      .catch(() => {})
      .finally(() => {
        inFlight = false;
        if (changed) send();
      });
  };
  const testOf = (title: string) => (state.tests[title] ??= { base: 0, head: 0 });

  return {
    /** The tests the comparison runs, before its first launch. */
    starting(titles: readonly string[]): void {
      for (const t of titles) testOf(t);
      send();
    },
    /** A launch (or its rerun of the tests that failed) starts. */
    launch(launch: NonNullable<ProgressState['launch']>): void {
      state.phase = 'testing';
      state.launch = launch;
      state.running = [];
      send();
    },
    /** The tests of the running launch that run now. */
    running(titles: readonly string[]): void {
      if (titles.length === state.running.length && titles.every((t, i) => t === state.running[i])) return;
      state.running = [...titles];
      send();
    },
    /** A launch ended: `measured` are the tests it measured fully, `decided` those that run no more and why. */
    launched(side: Side, measured: readonly string[], decided: readonly { title: string; status: TestStatus }[]): void {
      for (const t of measured) testOf(t)[side]++;
      for (const { title, status } of decided) if (status !== 'compared') testOf(title).status = status;
      state.running = [];
      send();
    },
    /** Nothing more is sent; a request in flight still ends on its own. */
    close(): void {
      closed = true;
    },
  };
}

/** A line of `PERFKIT_PROGRESS_FILE`. */
type TestLine = { test: string; state: 'started' | 'ended' };

/**
 * Notes that a perf test starts or ends, for the comparison that runs this process (no-op without `PERFKIT_PROGRESS_FILE`). Never
 * throws: progress is not worth failing a test for.
 */
export function noteTest(test: string, state: TestLine['state'], env: NodeJS.ProcessEnv = process.env): void {
  const file = env.PERFKIT_PROGRESS_FILE;
  if (!file) return;
  try {
    appendFileSync(file, JSON.stringify({ test, state } satisfies TestLine) + '\n');
  } catch {}
}

/** How often a launch's test lines are read while it runs. */
const FOLLOW_MS = 1_000;

/**
 * Calls `onRunning` with the tests that run now, in the order they started, each time a launch's child notes a change in `file`
 * (its workers all write there), until the returned stop, which reads what is left. A file that doesn't exist yet is read again later.
 */
export function followTests(file: string, onRunning: (titles: string[]) => void, everyMs = FOLLOW_MS): () => void {
  const running = new Set<string>();
  let offset = 0;
  let partial = '';
  // a read can end inside a multi-byte character: the decoder keeps its first bytes for the next one
  const decoder = new StringDecoder('utf8');
  const read = () => {
    let fd: number;
    try {
      fd = openSync(file, 'r');
    } catch {
      return;
    }
    try {
      const buf = Buffer.alloc(64 * 1024);
      for (let n; (n = readSync(fd, buf, 0, buf.length, offset)) > 0; offset += n) partial += decoder.write(buf.subarray(0, n));
    } finally {
      closeSync(fd);
    }
    const lines = partial.split('\n');
    partial = lines.pop() ?? '';
    if (!lines.length) return;
    for (const l of lines) {
      try {
        const { test, state } = JSON.parse(l) as TestLine;
        if (state === 'started') running.add(test);
        else running.delete(test);
      } catch {}
    }
    onRunning([...running]);
  };
  const timer = setInterval(read, everyMs);
  return () => {
    clearInterval(timer);
    read();
  };
}
