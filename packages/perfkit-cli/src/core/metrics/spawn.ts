import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { helperEnv } from './native.ts';
import type { Monitor } from './types.ts';

/** Spawns a helper that streams data on stdout, with a startup timeout and a watchdog. stderr is kept for diagnostics only. */
export async function collectorProcess(command: string, args: string[], options: {
  signal: AbortSignal;
  data: (chunk: Buffer, ready: () => void) => void;
  label: string;
  shutdown?: () => Promise<void>;
  /** ms without data after the first sample before the stream is declared dead (default 6000). */
  watchdogMs?: number;
}): Promise<Monitor> {
  options.signal.throwIfAborted();
  const child: ChildProcessWithoutNullStreams = spawn(command, args, { stdio: 'pipe', shell: false, env: helperEnv() });
  let diagnostics = '';
  let failure: Error | undefined;
  let stopping: Promise<void> | undefined;
  let end!: (error: Error) => void;
  let exited!: () => void;
  let ready!: () => void;
  let watchdog: NodeJS.Timeout | undefined;
  let started = false;
  const closed = new Promise<Error>((resolve) => { end = resolve; });
  const exit = new Promise<void>((resolve) => { exited = resolve; });
  const first = new Promise<void>((resolve) => { ready = resolve; });
  const stop = (): Promise<void> => {
    if (stopping) return stopping;
    stopping = (async () => {
      const timer = setTimeout(() => child.kill('SIGKILL'), 4000);
      try {
        if (options.shutdown) await options.shutdown();
        child.stdin.end();
        await exit;
      } finally { clearTimeout(timer); clearTimeout(watchdog); }
    })();
    return stopping;
  };
  const abort = () => { void stop().catch(() => {}); };
  options.signal.addEventListener('abort', abort, { once: true });
  child.stderr.on('data', (chunk: Buffer) => { diagnostics = (diagnostics + chunk.toString('utf8')).slice(-4096); });
  child.stdout.on('data', (chunk: Buffer) => {
    if (stopping || failure) return;
    try {
      options.data(chunk, () => { started = true; ready(); });
      if (started) {
        clearTimeout(watchdog);
        watchdog = setTimeout(() => {
          failure = new Error(`The device stopped sending ${options.label} data. Reconnect and retry.`);
          end(failure);
          void stop().catch(() => {});
        }, options.watchdogMs ?? 6000);
        watchdog.unref();
      }
    } catch (error) {
      failure = error instanceof Error ? error : new Error(String(error));
      end(failure);
      void stop().catch(() => {});
    }
  });
  child.stdin.on('error', () => {});
  child.once('error', (error) => { failure = error; end(error); });
  child.once('close', (code, signal) => {
    options.signal.removeEventListener('abort', abort);
    clearTimeout(watchdog);
    exited();
    end(failure ?? new Error(diagnostics.trim() || `${options.label} collector exited (${code ?? signal}).`));
  });
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`The device did not produce live ${options.label} samples.`)), 15000);
  });
  const disconnected = closed.then((error) => { throw error; });
  try {
    await Promise.race([first, timeout, disconnected]);
    options.signal.throwIfAborted();
    return { stop, closed };
  } catch (error) { await stop(); throw error; }
  finally { clearTimeout(timer); }
}
