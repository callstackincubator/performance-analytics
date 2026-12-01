import { createInterface } from 'node:readline';
import * as clack from '@clack/prompts';
import type { LabSink } from './sink.ts';

type Platform = 'ios' | 'android';

/** The SDK call the app needs, shown wherever its absence is a likely cause. */
export const INIT_SNIPPET = `import { PerformanceAnalytics } from 'margelo-analytics-sdk';\nPerformanceAnalytics.init({ /* your config */ });`;

/**
 * "No lab samples arrived": the likely causes in the order to check them. `reached` says whether the sink saw any request at all:
 * when it did, the SDK runs and the network path works, so the Local Network / adb causes drop out.
 */
export function noSamplesMessage(platform: Platform, seconds: number, reached = false): string {
  const causes = reached
    ? ['the app reached this Mac but sent no samples: it was likely built before lab protocol v2, rebuild it with `perfkit-cli build ' + platform + '`']
    : [
        "the app never calls `PerformanceAnalytics.init(...)` from `margelo-analytics-sdk` (call it once at startup, in the app's entry file, so the SDK starts)",
        ...(platform === 'ios' ? ["the iPhone's Local Network permission for the app was denied or is still pending (Settings → Privacy & Security → Local Network → turn the app on, then run again)"] : []),
        `the app was not built with \`perfkit-cli build ${platform}\` (lab mode)`,
        ...(platform === 'android' ? ['adb reverse is not in place or the device is not authorized: check `adb devices`'] : ['the phone is not on the same network as this Mac, or a firewall blocks incoming connections for node']),
      ];
  return `no lab samples arrived within ${seconds} s. Likely causes, in order:\n${causes.map((c, i) => `  ${i + 1}. ${c}`).join('\n')}`;
}

/** What to accept on the device on a first run, for the note shown while waiting. */
export function firstRunNote(platform: Platform): string {
  return platform === 'ios'
    ? ['On the iPhone, accept any prompt that is showing:', '  - "Allow <app> to find and connect to devices on your local network" → Allow (without it no samples reach this Mac)', '  - an untrusted developer: Settings → General → VPN & Device Management → trust the developer', '  - the automation / UI Automation prompt → Enable / Allow', 'If none shows, the app may not call PerformanceAnalytics.init(...).'].join('\n')
    : ['On the phone, accept any dialog that is showing (USB debugging authorization, install via USB, notification or other permission prompts).', 'If none shows, check `adb devices` and that the app calls PerformanceAnalytics.init(...).'].join('\n');
}

/** Error text of a failed iOS launch/install/automation step that points at an untrusted developer or a missing automation permission. */
export function explainDeviceFailure(message: string): string | undefined {
  if (/not been explicitly trusted|untrusted developer|invalid code signature|profile.*not.*trusted|could not be verified/i.test(message)) {
    return 'the developer is not trusted on the iPhone: Settings → General → VPN & Device Management → trust it, then run again.';
  }
  if (/developer mode/i.test(message)) return 'Developer Mode is off on the iPhone: Settings → Privacy & Security → Developer Mode → on, restart, then run again.';
  if (/not authorized for automation|enable ui automation|automation.*(permission|denied|not enabled)|timed out.*(automation|xctest|runner)/i.test(message)) {
    return 'the iPhone has not allowed UI automation for the runner: accept the prompt on the device (Settings → Developer → Enable UI Automation), then run again.';
  }
  return undefined;
}

/**
 * `perfkit-cli run` decides whether a person is at the terminal and hands the answer to e2e's test worker through this env var. The
 * worker cannot decide itself: e2e forks it with stdin ignored, so `process.stdin.isTTY` is false there on every real run.
 */
export const INTERACTIVE_ENV = 'PERFKIT_INTERACTIVE';

/** For the `run` parent: interactive when stdin and stdout are a TTY and it is not CI; PERFKIT_INTERACTIVE=0 forces a fast fail. */
export function interactiveForRun(tty: { stdin?: boolean; stdout?: boolean }, env: NodeJS.ProcessEnv = process.env): '1' | '0' {
  if (env[INTERACTIVE_ENV] === '0') return '0';
  const ci = !!env.CI && env.CI !== '0' && env.CI !== 'false';
  return tty.stdin && tty.stdout && !ci ? '1' : '0';
}

/** In the worker: what the parent decided. Without the variable (a direct `e2e run`) fall back to this process's own TTYs. */
export function interactiveFromEnv(env: NodeJS.ProcessEnv = process.env, tty = !!process.stdin.isTTY && !!process.stdout.isTTY): boolean {
  const v = env[INTERACTIVE_ENV];
  return v === '1' ? true : v === '0' ? false : tty;
}

export type FirstRunOptions = {
  platform: Platform;
  timeoutMs: number;
  /** Wait for the user to accept device prompts. Default: what `perfkit-cli run` decided (INTERACTIVE_ENV), else both stdin and stdout are a TTY. */
  interactive?: boolean;
  /** How long to keep waiting once the note is shown (default 5 min). */
  patienceMs?: number;
  /** Injected in tests: shows the note; `enter` (absent when stdin cannot be read) resolves when the user presses Enter. */
  prompt?: { note(text: string): void; enter?(): { promise: Promise<void>; cancel(): void } };
};

const defaultPrompt: NonNullable<FirstRunOptions['prompt']> = {
  note: (text) => clack.note(text, 'Waiting for the app on the device'),
  // e2e's worker has stdin ignored: there is nothing to read, so the Enter option is left out there
  enter: process.stdin.isTTY
    ? () => {
        const rl = createInterface({ input: process.stdin });
        let cancel = () => {};
        const promise = new Promise<void>((resolve) => {
          rl.once('line', () => resolve());
          cancel = () => { rl.close(); resolve(); };
        });
        return { promise, cancel: () => { cancel(); process.stdin.pause(); } };
      }
    : undefined,
};

/**
 * Waits for the app's first sample. On a TTY a miss is not fatal: it shows what to accept on the device and keeps waiting until
 * samples arrive, Enter is pressed (then it fails with the causes) or `patienceMs` passes. Without a TTY it fails with the same
 * actionable message at once.
 */
export async function awaitFirstSamples(sink: LabSink, o: FirstRunOptions): Promise<void> {
  try {
    await sink.waitForSamples(o.timeoutMs);
    return;
  } catch {
    const interactive = o.interactive ?? interactiveFromEnv();
    const fail = () => new Error(`${noSamplesMessage(o.platform, Math.round(o.timeoutMs / 1000), sink.requests > 0)}`);
    if (!interactive) throw fail();
  }
  const prompt = o.prompt ?? defaultPrompt;
  const enter = prompt.enter?.();
  prompt.note(`${firstRunNote(o.platform)}\n\n${enter ? 'Waiting for samples; press Enter to stop waiting.' : 'Waiting for samples (up to 5 minutes); Ctrl+C stops the run.'}`);
  const patience = o.patienceMs ?? 300_000;
  let timer: NodeJS.Timeout | undefined;
  const stop = new AbortController();
  try {
    const got = await Promise.race([
      sink.waitForSamples(patience, stop.signal).then(() => true, () => false),
      ...(enter ? [enter.promise.then(() => false)] : []),
      new Promise<boolean>((r) => { timer = setTimeout(() => r(false), patience + 100); }),
    ]);
    if (!got) throw new Error(noSamplesMessage(o.platform, Math.round(o.timeoutMs / 1000), sink.requests > 0));
  } finally {
    stop.abort();
    clearTimeout(timer);
    enter?.cancel();
  }
}
