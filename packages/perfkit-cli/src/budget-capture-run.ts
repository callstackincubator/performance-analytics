/**
 * `perfkit-cli budget capture` orchestration: pick the device, run the tests there (a normal `perfkit-cli run --runs n` child, so device
 * preparation, environment and build reuse behave exactly as in a run), turn the reports into budgets, and edit the contract files.
 * Nothing is written unless every selected test measured something and every reference-device rule passes.
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { BudgetCaptureArgs } from './args.ts';
import { DEFAULT_CAPTURE_RUNS, DEFAULT_HEADROOM_PCT, captureLimits, decideReference, measuredSamples, type Captured } from './budget-capture.ts';
import { editContract, loadTypescript, renderDiff, type CaptureTest, type SourceTest } from './budget-source.ts';
import { loadAllContracts, filterContracts, type ContractTest } from './manifest.ts';
import { readReports, resolveDevice, runCli, tail } from './run-child.ts';
import { titleGrepArgs } from './title-grep.ts';
import { configuredBundleId, e2eConfigName } from './e2e-config.ts';
import { targetsOf } from './device-switch.ts';
import { detectPlatforms } from './init.ts';
import { describeReference, describeRunDevice, type ReferenceSpec, type RunDevice } from './reference-device.ts';
import { latestPerTitle, reportDir, type PerfReport } from './report.ts';
import type { MetricKey } from './metrics.ts';

export class CaptureError extends Error {}

export type CaptureOutcome = { lines: string[]; written: string[]; exitCode: number };

const fmtNum = (n: number) => String(Math.round(n * 100) / 100);

/** Runs the capture; returns what to print. Throws CaptureError for anything that stops it before the files are touched. */
export async function runBudgetCapture(args: BudgetCaptureArgs, root: string, log: (m: string) => void = (m) => console.log(m)): Promise<CaptureOutcome> {
  const runs = args.runs ?? DEFAULT_CAPTURE_RUNS;
  const headroom = args.headroom ?? DEFAULT_HEADROOM_PCT;
  const platforms = detectPlatforms(root);
  const platform = args.platform ?? (platforms.length === 1 ? platforms[0] : undefined);
  if (!platform) throw new CaptureError(`this project has ${platforms.join(' and ')} targets: name one (perfkit-cli budget capture ios|android)`);
  const configName = e2eConfigName(root);
  if (!configName || !configuredBundleId(root, platform)) throw new CaptureError(`no ${platform} target with app.bundleId in e2e.config.ts`);
  const target = targetsOf(readFileSync(join(root, configName), 'utf8'), platform)[0];
  if (!target) throw new CaptureError(`e2e.config.ts has no ${platform} target`);

  const all = await loadAllContracts(root);
  delete process.env.PERF_COLLECT_ONLY;
  let selected: ContractTest[];
  try {
    selected = filterContracts(all, args.filters);
  } catch (e) {
    throw new CaptureError((e as Error).message);
  }
  if (!selected.length) throw new CaptureError('no perf contracts selected (performance/*.perf.ts)');
  const noSite = selected.filter((t) => !t.site);
  if (noSite.length) throw new CaptureError(`could not tell where ${noSite.map((t) => `'${t.title}'`).join(', ')} is declared in its file; nothing to edit`);

  const { device, value } = await resolveDevice(root, platform, args.device).catch((e) => {
    throw new CaptureError((e as Error).message);
  });
  // what is known before the run: refuse a different reference device now, not after minutes of measuring
  const early: RunDevice = { platform, kind: device.kind, name: device.name, id: device.id };
  const early_refusals = selected.flatMap((t) => {
    const d = decideReference(t.devices?.[platform], early, args.replaceReference, t.title);
    return d.action === 'refuse' && t.devices?.[platform] ? [d.message] : [];
  });
  if (early_refusals.length) throw new CaptureError(`${early_refusals.join('\n')}\nNothing was measured or changed.`);

  log(`perfkit-cli budget capture · ${platform} · ${describeRunDevice(early)} · ${runs} run${runs === 1 ? '' : 's'} · +${headroom}% headroom${args.dryRun ? ' · dry run' : ''}`);
  log(`  tests: ${selected.map((t) => t.title).join(' | ')}`);

  // ---- measure
  const stamp = new Date().toISOString().slice(0, 19).replace(/:/g, '-');
  mkdirSync(reportDir(root), { recursive: true });
  const out = mkdtempSync(join(reportDir(root), `capture-${stamp}-`));
  writeFileSync(join(reportDir(root), '.gitignore'), '*\n');
  const files = [...new Set(selected.flatMap((t) => (t.file ? [`performance/${t.file}`] : [])))];
  const logFile = join(out, 'run.log');
  log(`  measuring: perfkit-cli run ${files.join(' ')} --runs ${runs} --device ${device.kind === 'device' ? value : device.id}  (log: ${relative(root, logFile)})`);
  const grep = titleGrepArgs(all, selected);
  if (grep.length) log(`  only the selected tests run (e2e --grep, one pattern per test); the other tests of those files are skipped`);
  const status = await runCli(['run', ...files, '--target', target, '--runs', String(runs), ...grep, '--device', device.kind === 'device' ? value : device.id], { cwd: root, env: { PERFKIT_REPORT_DIR: out }, logFile });
  const reports = latestPerTitle(readReports(out));
  const byTitle = new Map<string, PerfReport>(reports.map((r) => [r.title, r]));

  // ---- numbers per test
  const problems: string[] = [];
  const measuredBy = new Map<string, { report: PerfReport; limits: Captured; measured: Record<string, { p50: number; p95: number }>; skipped: { metric: MetricKey; why: string }[]; device: RunDevice }>();
  for (const t of selected) {
    const report = byTitle.get(t.title);
    if (!report) {
      problems.push(`${t.title}: no report (the run exited ${status}); last lines of ${relative(root, logFile)}:\n${tail(logFile)}`);
      continue;
    }
    const cap = captureLimits(measuredSamples(report), headroom);
    if (!Object.keys(cap.limits).length) {
      problems.push(`${t.title}: nothing was measured (${report.error ?? 'no measured iteration passed'}); see ${relative(root, logFile)}`);
      continue;
    }
    const ran = report.runDevice ?? early;
    measuredBy.set(t.title, { report, ...cap, device: ran });
  }
  if (problems.length) throw new CaptureError(`${problems.join('\n')}\nNothing was changed.`);

  // ---- the reference device rules, on the device that really ran
  const lines: string[] = [];
  const refusals: string[] = [];
  const decisions = new Map<string, ReturnType<typeof decideReference>>();
  for (const t of selected) {
    const m = measuredBy.get(t.title)!;
    const d = decideReference(t.devices?.[platform], m.device, args.replaceReference, t.title);
    decisions.set(t.title, d);
    if (d.action === 'refuse') refusals.push(d.message);
  }
  if (refusals.length) throw new CaptureError(`${[...new Set(refusals)].join('\n')}\nNothing was changed.`);
  const ranOn = measuredBy.get(selected[0].title)!.device;
  if (selected.some((t) => measuredBy.get(t.title)!.device.id !== ranOn.id)) throw new CaptureError('the tests did not all run on the same device; nothing was changed');

  // ---- report to the user
  for (const t of selected) {
    const m = measuredBy.get(t.title)!;
    const d = decisions.get(t.title)!;
    lines.push('', `${t.title}  (${m.report.runs?.length ?? 1} run${(m.report.runs?.length ?? 1) === 1 ? '' : 's'}, ${m.report.runs ? m.report.runs.reduce((n, r) => n + r.measures.reduce((k, x) => k + x.iterations.filter((i) => i.phase === 'measured' && i.run.pass).length, 0), 0) : '?'} measured iterations)`);
    for (const [metric, lim] of Object.entries(m.limits) as [MetricKey, { p50: number; p95: number }][]) {
      const raw = m.measured[metric]!;
      lines.push(`  ${metric.padEnd(14)} measured p50 ${fmtNum(raw.p50)} / p95 ${fmtNum(raw.p95)}  ->  budget p50 ${lim.p50} / p95 ${lim.p95}`);
    }
    for (const s of m.skipped) lines.push(`  ${s.metric.padEnd(14)} skipped: ${s.why}`);
    lines.push(`  ${d.action === 'numbers-only' ? 'reference: ' : ''}${d.action === 'refuse' ? '' : d.note}`);
    if (d.action === 'numbers-only') for (const w of d.warnings) lines.push(`  ⚠ ${w}`);
  }

  // ---- edit the files
  const ts = loadTypescript(root);
  const byFile = new Map<string, ContractTest[]>();
  for (const t of selected) byFile.set(t.site!.file, [...(byFile.get(t.site!.file) ?? []), t]);
  const comment = `captured by perfkit-cli budget capture on ${describeRunDevice(ranOn)}: ${runs} run${runs === 1 ? '' : 's'}, +${headroom}% headroom`;
  const edits: { file: string; before: string; after: string; changes: string[] }[] = [];
  for (const [file, tests] of byFile) {
    const before = readFileSync(file, 'utf8');
    const siteOf = (t: ContractTest): SourceTest => ({ title: t.title, site: { line: t.site!.line, col: t.site!.col } });
    const captured: CaptureTest[] = tests.map((t) => {
      const d = decisions.get(t.title)!;
      const ref = d.action === 'write' || d.action === 'replace' ? (d.device[platform] as ReferenceSpec) : undefined;
      return { ...siteOf(t), limits: measuredBy.get(t.title)!.limits, ...(ref ? { reference: ref } : {}) };
    });
    const result = editContract(ts, before, { platform, captured, all: all.filter((t) => t.site?.file === file).map(siteOf), comment }, file);
    if ('problems' in result) problems.push(...result.problems.map((p) => `${relative(root, file)}: ${p}`));
    else edits.push({ file, before, after: result.text, changes: result.changes });
  }
  if (problems.length) {
    lines.push('', ...problems);
    return { lines: [...lines, '', 'Nothing was written.'], written: [], exitCode: 1 };
  }
  const written: string[] = [];
  for (const e of edits) {
    const rel = relative(root, e.file);
    if (e.before === e.after) {
      lines.push('', `${rel}: already up to date, no change`);
      continue;
    }
    lines.push('', ...e.changes.map((c) => `  ${c}`), '', renderDiff(e.before, e.after, rel));
    if (!args.dryRun) {
      writeFileSync(e.file, e.after);
      written.push(rel);
    }
  }
  lines.push('', args.dryRun ? 'Dry run: nothing written.' : written.length ? `Written: ${written.join(', ')}. Review the diff and commit it; \`perfkit-cli run\` now enforces these budgets on ${describeReference(referenceOf(ranOn))}.` : 'Nothing to write.');
  return { lines, written, exitCode: 0 };
}

const referenceOf = (d: RunDevice): ReferenceSpec => ({ name: d.kind === 'device' ? (d.model ?? d.name ?? '') : (d.name ?? d.model ?? ''), kind: d.kind as never });
