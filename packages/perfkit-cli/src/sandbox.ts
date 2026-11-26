import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/**
 * Runs model-written generator source in a separate, locked-down Node process.
 *
 * Child flags (Node >= 22, verified on 24.3):
 *   --permission                       fs/child-process/worker/addon/wasi all denied by default
 *   --allow-fs-read=<worker file>      the only readable path (needed to load the worker itself)
 *   --disallow-code-generation-from-strings   eval / new Function die in every realm
 *   --max-old-space-size=<MB>          heap cap
 * Plus: empty env, no stdio besides stdin/stdout/stderr, SIGKILL on timeout, stdout byte cap.
 * NOT enforced: network (Node has no --allow-net before v25). The worker also strips process.getBuiltinModule/binding,
 * and the generator never gets `require`, `process`, or a way to code-generate, but a hypothetical vm escape could
 * still open sockets. Residual risk is documented in the report; run `perfkit-cli mocks` on a machine you trust accordingly.
 */
export type SandboxLimits = { timeoutMs: number; maxHeapMb: number; maxOutputBytes: number };
export const DEFAULT_LIMITS: SandboxLimits = { timeoutMs: 10_000, maxHeapMb: 128, maxOutputBytes: 32 * 1024 * 1024 };

const WORKER = fileURLToPath(new URL('./sandbox-worker.mjs', import.meta.url));

const FORBIDDEN: { re: RegExp; label: string }[] = [
  { re: /\brequire\b/, label: 'require' },
  { re: /\bimport\b/, label: 'import' },
  { re: /\bprocess\b/, label: 'process' },
  { re: /\bglobalThis\b/, label: 'globalThis' },
  { re: /\beval\b/, label: 'eval' },
  { re: /\bFunction\b/, label: 'Function' },
  { re: /constructor/, label: 'constructor' },
  { re: /__proto__/, label: '__proto__' },
  { re: /\bfetch\b/, label: 'fetch' },
  { re: /child_process/, label: 'child_process' },
];

/** Returns a rejection reason, or undefined when the source passes the (best-effort, not security-critical) deny-list. */
export function staticCheck(source: string): string | undefined {
  const hit = FORBIDDEN.find((f) => f.re.test(source));
  return hit ? `generator source contains forbidden token "${hit.label}"; use only plain JS, rng() and the loop index` : undefined;
}

export function runInSandbox(generator: string, items: number, seed: number, limits: Partial<SandboxLimits> = {}): unknown[] {
  const rejected = staticCheck(generator);
  if (rejected) throw new Error(rejected);
  return execSandbox(generator, items, seed, limits);
}

/** Skips the deny-list. Exists so tests can prove the process-level sandbox holds on its own. Do not call from product code. */
export function execSandbox(generator: string, items: number, seed: number, limits: Partial<SandboxLimits> = {}): unknown[] {
  const l = { ...DEFAULT_LIMITS, ...limits };
  const res = spawnSync(
    process.execPath,
    [
      '--permission',
      `--allow-fs-read=${WORKER}`,
      '--disallow-code-generation-from-strings',
      `--max-old-space-size=${l.maxHeapMb}`,
      WORKER,
    ],
    {
      input: JSON.stringify({ generator, items, seed }),
      env: {},
      cwd: '/',
      timeout: l.timeoutMs,
      killSignal: 'SIGKILL',
      maxBuffer: l.maxOutputBytes,
      encoding: 'utf8',
      windowsHide: true,
    },
  );
  const err = res.error as (Error & { code?: string }) | undefined;
  if (err?.code === 'ETIMEDOUT') throw new Error(`generator timed out after ${l.timeoutMs}ms (infinite loop?)`);
  if (err?.code === 'ENOBUFS') throw new Error(`generator output exceeded ${l.maxOutputBytes} bytes`);
  if (err) throw new Error(`generator sandbox failed: ${err.message}`);
  if (res.status !== 0) {
    const msg = (res.stderr || '').split('\n').find((x) => /Error|heap|memory/i.test(x)) ?? `signal ${res.signal ?? ''} status ${res.status}`;
    throw new Error(`generator failed in sandbox: ${msg.slice(0, 200)}`);
  }
  try {
    const out = JSON.parse(res.stdout);
    if (!Array.isArray(out)) throw new Error('not an array');
    return out;
  } catch (e) {
    throw new Error(`generator produced invalid output: ${(e as Error).message}`);
  }
}
