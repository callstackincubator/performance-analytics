import assert from 'node:assert/strict';
import { test } from 'node:test';
import { awaitFirstSamples, explainDeviceFailure, INTERACTIVE_ENV, interactiveForRun, interactiveFromEnv, noSamplesMessage } from './first-run.ts';
import { LabSink } from './sink.ts';

const batch = JSON.stringify({ v: 2, samples: [{ seq: 1, tm: 100, cpuTicks: 5, memBytes: 1000 }], clkTck: 100, pings: [{ t0: 0, t1: 0, th: 0 }], sendTm: 200 });
const prompt = (pressEnterAfterMs?: number) => {
  const shown: string[] = [];
  return {
    shown,
    p: {
      note: (t: string) => void shown.push(t),
      enter: () => {
        let resolve!: () => void;
        const promise = new Promise<void>((r) => { resolve = r; });
        if (pressEnterAfterMs !== undefined) setTimeout(resolve, pressEnterAfterMs);
        return { promise, cancel: resolve };
      },
    },
  };
};

test('the no-samples message lists the causes in order, iOS and Android', () => {
  const ios = noSamplesMessage('ios', 15);
  assert.ok(ios.indexOf('PerformanceAnalytics.init') < ios.indexOf('Local Network'));
  assert.ok(ios.indexOf('Local Network') < ios.indexOf('perfkit-cli build ios'));
  const android = noSamplesMessage('android', 15);
  assert.ok(android.indexOf('PerformanceAnalytics.init') < android.indexOf('perfkit-cli build android'));
  assert.ok(android.indexOf('perfkit-cli build android') < android.indexOf('adb devices'));
  assert.doesNotMatch(android, /Local Network/);
  assert.doesNotMatch(noSamplesMessage('ios', 15, true), /Local Network/);
});

test('device failure text maps to what to accept', () => {
  assert.match(explainDeviceFailure('The profile has not been explicitly trusted by the user') ?? '', /VPN & Device Management/);
  assert.match(explainDeviceFailure('Developer Mode disabled') ?? '', /Developer Mode/);
  assert.match(explainDeviceFailure('UI automation is not enabled on device') ?? '', /UI automation/);
  assert.equal(explainDeviceFailure('something else'), undefined);
});

test('without a TTY a miss fails at once with the causes', async () => {
  await assert.rejects(awaitFirstSamples(new LabSink(), { platform: 'ios', timeoutMs: 20, interactive: false }), /Likely causes[\s\S]*Local Network/);
});

test('on a TTY a miss shows the note, then samples arriving resumes the run', async () => {
  const sink = new LabSink();
  const { shown, p } = prompt();
  setTimeout(() => sink.handle('/lab/samples', batch), 120);
  await awaitFirstSamples(sink, { platform: 'ios', timeoutMs: 20, interactive: true, prompt: p });
  assert.equal(shown.length, 1);
  assert.match(shown[0]!, /local network/i);
});

test('on a TTY, Enter stops the wait with the causes; so does running out of patience', async () => {
  await assert.rejects(awaitFirstSamples(new LabSink(), { platform: 'android', timeoutMs: 20, interactive: true, prompt: prompt(30).p }), /Likely causes/);
  await assert.rejects(awaitFirstSamples(new LabSink(), { platform: 'android', timeoutMs: 20, patienceMs: 60, interactive: true, prompt: prompt().p }), /Likely causes/);
});

test('the run parent decides: TTY on both ends and not CI; CI and PERFKIT_INTERACTIVE=0 fail fast', () => {
  assert.equal(interactiveForRun({ stdin: true, stdout: true }, {}), '1');
  assert.equal(interactiveForRun({ stdin: false, stdout: true }, {}), '0');
  assert.equal(interactiveForRun({ stdin: true, stdout: false }, {}), '0');
  assert.equal(interactiveForRun({ stdin: true, stdout: true }, { CI: 'true' }), '0');
  assert.equal(interactiveForRun({ stdin: true, stdout: true }, { CI: '0' }), '1');
  assert.equal(interactiveForRun({ stdin: true, stdout: true }, { [INTERACTIVE_ENV]: '0' }), '0');
});

test('the worker follows the parent even though its own stdin is not a TTY', () => {
  assert.equal(interactiveFromEnv({ [INTERACTIVE_ENV]: '1' }, false), true);
  assert.equal(interactiveFromEnv({ [INTERACTIVE_ENV]: '0' }, true), false);
  assert.equal(interactiveFromEnv({}, true), true);
  assert.equal(interactiveFromEnv({}, false), false);
});

test('worker without a TTY: env says interactive, so a miss waits (no Enter option) and resumes when samples arrive', async () => {
  const prev = process.env[INTERACTIVE_ENV];
  process.env[INTERACTIVE_ENV] = '1';
  try {
    const sink = new LabSink();
    const shown: string[] = [];
    setTimeout(() => sink.handle('/lab/samples', batch), 120);
    await awaitFirstSamples(sink, { platform: 'ios', timeoutMs: 20, prompt: { note: (t) => void shown.push(t) } });
    assert.equal(shown.length, 1);
    assert.doesNotMatch(shown[0]!, /press Enter/);
    assert.match(shown[0]!, /up to 5 minutes/);
    // and with nobody there (env 0 / CI) it still fails fast with the causes
    process.env[INTERACTIVE_ENV] = '0';
    await assert.rejects(awaitFirstSamples(new LabSink(), { platform: 'ios', timeoutMs: 20 }), /Likely causes/);
  } finally {
    if (prev === undefined) delete process.env[INTERACTIVE_ENV];
    else process.env[INTERACTIVE_ENV] = prev;
  }
});

test('without an Enter option the wait ends at the patience cap with the causes', async () => {
  await assert.rejects(awaitFirstSamples(new LabSink(), { platform: 'ios', timeoutMs: 20, patienceMs: 60, interactive: true, prompt: { note: () => {} } }), /Likely causes/);
});
