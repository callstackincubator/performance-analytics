import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { DeviceMeta, DeviceState } from './device-meta.ts';
import { changedConditions, clearHistory, historyKeep, historyKey, readHistory, recordRun, type HistoryEntry } from './history.ts';
import { aggregate, checkBudgets } from './metrics.ts';
import { REPORT_DIR, renderMarkdown, writeReport, type PerfReport } from './report.ts';
import { renderCliSummary } from './summary.ts';
import { renderHtml } from './html.ts';

const state = (saver: 'on' | 'off', thermal = 0): DeviceState => ({
  at: 'x', thermalStatus: { value: thermal }, skinC: { value: 30 }, batteryC: { value: 30 }, apC: { value: 30 }, batteryLevel: { value: 80 },
  charging: { value: 'discharging' }, lowPower: { value: saver }, cpuCaps: { value: [{ cpus: 'cpu0-3', maxKhz: 2000000, capKhz: 2000000 }] },
});
const meta = (saver: 'on' | 'off', thermal = 0): DeviceMeta => ({
  profile: { platform: 'android', model: { value: 'Pixel' }, os: { value: 'Android 15' }, cpuCores: { value: 8 }, ramMb: { value: 8000 }, cpuMaxFreq: { value: [] }, chargeProtection: { value: 'off' } },
  state: { before: state(saver, thermal), after: state(saver, thermal) },
});
const entry = (stamp: string, deviceMeta?: DeviceMeta, title = 'open list', target = 'pixel'): HistoryEntry => ({ title, target, stamp, startedAt: `${stamp.slice(0, 10)}T00:00:00.000Z`, status: 'passed', deviceMeta });
const report = (startedAt: string, deviceMeta?: DeviceMeta): PerfReport => ({
  title: 'open list', startedAt, durationMs: 1000, status: 'passed', device: 'pixel', build: 'release', fakeMetrics: [], metricSources: [], fpsScope: 'device', fpsAvailable: false,
  ...(deviceMeta ? { deviceMeta } : {}), iterations: { warmup: 0, measured: 0 }, setup: { steps: [] }, mocks: [],
  measures: [{ name: 'open', iterations: [], aggregate: aggregate([]), budgets: checkBudgets(aggregate([]), {}) }],
});
const tmp = () => join(mkdtempSync(join(tmpdir(), 'perf-hist-')), REPORT_DIR);

test('history is keyed by test title and target', () => {
  assert.equal(historyKey('Open List!', 'Pixel 7 (usb)'), 'open-list--pixel-7-usb');
  const dir = tmp();
  recordRun(dir, entry('2026-01-01T00-00-00'), 5);
  recordRun(dir, entry('2026-01-01T00-00-00', undefined, 'open list', 'other'), 5);
  assert.equal(readHistory(dir, 'open list', 'pixel').length, 1);
  assert.equal(readHistory(dir, 'open list', 'other').length, 1);
  assert.equal(readHistory(dir, 'nope', 'pixel').length, 0);
});

test('the first run has no previous run; a later one compares with the newest earlier invocation', () => {
  const dir = tmp();
  assert.equal(recordRun(dir, entry('2026-01-01T00-00-00', meta('off'))), undefined);
  const second = recordRun(dir, entry('2026-01-02T00-00-00', meta('on')))!;
  assert.equal(second.startedAt, '2026-01-01T00:00:00.000Z');
  assert.match(second.warnings.join('\n'), /conditions changed since the previous run: battery saver: off \(previous run 2026-01-01 00:00\) vs on \(this run\)/);
  // same stamp again (another run of the same invocation) rewrites its entry and still compares with the earlier invocation
  assert.equal(recordRun(dir, entry('2026-01-02T00-00-00', meta('on')))!.startedAt, '2026-01-01T00:00:00.000Z');
  assert.equal(readHistory(dir, 'open list', 'pixel').length, 2);
  // unchanged conditions: no warnings
  assert.deepEqual(recordRun(dir, entry('2026-01-03T00-00-00', meta('on')))!.warnings, []);
});

test('changedConditions flags device, saver and thermal changes; reports without metadata compare to nothing', () => {
  const cur = { startedAt: 'x', deviceMeta: meta('on', 2) };
  const w = changedConditions(entry('2026-01-01T00-00-00', meta('off', 0)), cur).join('\n');
  assert.match(w, /battery saver/);
  assert.match(w, /thermal status/);
  assert.deepEqual(changedConditions(entry('2026-01-01T00-00-00'), cur), []);
});

test('retention keeps the newest N entries, 0 disables, env overrides the default', () => {
  const dir = tmp();
  for (let d = 1; d <= 5; d++) recordRun(dir, entry(`2026-01-0${d}T00-00-00`), 3);
  assert.deepEqual(readHistory(dir, 'open list', 'pixel').map((e) => e.stamp), ['2026-01-03T00-00-00', '2026-01-04T00-00-00', '2026-01-05T00-00-00']);
  const off = tmp();
  assert.equal(recordRun(off, entry('2026-01-01T00-00-00'), 0), undefined);
  assert.equal(existsSync(join(off, 'history')), false);
  assert.equal(historyKeep({}), 10);
  assert.equal(historyKeep({ PERFKIT_HISTORY_KEEP: '3' }), 3);
  assert.equal(historyKeep({ PERFKIT_HISTORY_KEEP: 'junk' }), 10);
});

test('clearHistory removes all, or only matching tests', () => {
  const dir = tmp();
  recordRun(dir, entry('2026-01-01T00-00-00'), 5);
  recordRun(dir, entry('2026-01-01T00-00-00', undefined, 'checkout', 'pixel'), 5);
  assert.deepEqual(clearHistory(dir, 'checkout'), ['checkout--pixel']);
  assert.equal(readHistory(dir, 'open list', 'pixel').length, 1);
  assert.deepEqual(clearHistory(dir), ['open-list--pixel']);
  assert.deepEqual(clearHistory(dir), []);
});

test('writeReport warns on the second invocation when battery saver was toggled, in summary, markdown and html', () => {
  const root = mkdtempSync(join(tmpdir(), 'perf-hist-w-'));
  const first = writeReport(root, report('2026-01-01T00:00:00.000Z', meta('off')), { stamp: '2026-01-01T00-00-00' });
  assert.equal(first.previousRun, undefined);
  const second = writeReport(root, report('2026-01-02T00:00:00.000Z', meta('on')), { stamp: '2026-01-02T00-00-00' });
  assert.equal(second.previousRun!.warnings.length > 0, true);
  const dir = join(root, REPORT_DIR);
  assert.match(renderCliSummary(second, { color: false }), /conditions changed since the previous run.*battery saver/);
  assert.match(readFileSync(join(dir, 'report.md'), 'utf8'), /\*\*warning:\*\* conditions changed since the previous run/);
  assert.match(readFileSync(join(dir, 'index.html'), 'utf8'), /conditions changed since the previous run/);
  assert.match(renderMarkdown([second]), /battery saver/);
  assert.match(renderHtml([second]), /battery saver/);
  assert.deepEqual(readdirSync(join(dir, 'history')), ['open-list--android']);
  assert.equal(readFileSync(join(dir, '.gitignore'), 'utf8'), '*\n');
});

test('writeReport compares a run on another device of the same platform with the previous one, and flags the device change', () => {
  const root = mkdtempSync(join(tmpdir(), 'perf-hist-d-'));
  writeReport(root, { ...report('2026-01-01T00:00:00.000Z', meta('off')), device: 'iPhone 17 Pro', platform: 'ios' }, { stamp: '2026-01-01T00-00-00' });
  const other = meta('off');
  const second = writeReport(root, { ...report('2026-01-02T00:00:00.000Z', { ...other, profile: { ...other.profile, model: { value: 'Pixel 9' } } }), device: 'iPhone 17 Pro Max', platform: 'ios' }, { stamp: '2026-01-02T00-00-00' });
  assert.ok(second.previousRun, 'the second device continues the same history');
  assert.match(second.previousRun!.warnings.join('\n'), /device/i);
  assert.deepEqual(readdirSync(join(root, REPORT_DIR, 'history')), ['open-list--ios']);
});
