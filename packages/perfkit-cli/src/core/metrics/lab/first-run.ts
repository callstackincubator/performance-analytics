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

export type FirstRunOptions = {
  platform: Platform;
  timeoutMs: number;
  /** Wait for the user to accept device prompts. Default: both stdin and stdout are a TTY. */
  interactive?: boolean;
  /** How long to keep waiting once the note is shown (default 5 min). */
  patienceMs?: number;
  /** Injected in tests: shows the note; resolves when the user presses Enter. */
  prompt?: { note(text: string): void; enter(): { promise: Promise<void>; cancel(): void } };
};

const defaultPrompt: NonNullable<FirstRunOptions['prompt']> = {
  note: (text) => clack.note(text, 'Waiting for the app on the device'),
  enter() {
    const rl = createInterface({ input: process.stdin });
    let cancel = () => {};
    const promise = new Promise<void>((resolve) => {
      rl.once('line', () => resolve());
      cancel = () => { rl.close(); resolve(); };
    });
    return { promise, cancel: () => { cancel(); process.stdin.pause(); } };
  },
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
    const interactive = o.interactive ?? (!!process.stdin.isTTY && !!process.stdout.isTTY);
    const fail = () => new Error(`${noSamplesMessage(o.platform, Math.round(o.timeoutMs / 1000), sink.requests > 0)}`);
    if (!interactive) throw fail();
  }
  const prompt = o.prompt ?? defaultPrompt;
  prompt.note(`${firstRunNote(o.platform)}\n\nWaiting for samples; press Enter to stop waiting.`);
  const enter = prompt.enter();
  const patience = o.patienceMs ?? 300_000;
  let timer: NodeJS.Timeout | undefined;
  const stop = new AbortController();
  try {
    const got = await Promise.race([
      sink.waitForSamples(patience, stop.signal).then(() => true, () => false),
      enter.promise.then(() => false),
      new Promise<boolean>((r) => { timer = setTimeout(() => r(false), patience + 100); }),
    ]);
    if (!got) throw new Error(noSamplesMessage(o.platform, Math.round(o.timeoutMs / 1000), sink.requests > 0));
  } finally {
    stop.abort();
    clearTimeout(timer);
    enter.cancel();
  }
}
