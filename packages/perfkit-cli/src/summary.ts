import { compareWarnings, deviceLine, reportWarnings } from './device-meta.ts';
import { fmt, networkWarnings, referenceNotes, type PerfReport } from './report.ts';
import { budgetOp, type MetricKey } from './metrics.ts';

export type SummaryOptions = { color?: boolean };

/** Colour only on a TTY, never with NO_COLOR, forced by FORCE_COLOR. */
export function supportsColor(env: NodeJS.ProcessEnv = process.env, isTTY = Boolean(process.stdout.isTTY)): boolean {
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== '') return false;
  if (env.FORCE_COLOR !== undefined && env.FORCE_COLOR !== '0' && env.FORCE_COLOR !== '') return true;
  return isTTY && env.TERM !== 'dumb';
}

const pad = (s: string, n: number) => s + ' '.repeat(Math.max(0, n - s.length));
const padL = (s: string, n: number) => ' '.repeat(Math.max(0, n - s.length)) + s;

/** Per-test CLI summary: status line, mocks, then per measure an aligned metric table and budgets with ✓/✗. */
export function renderCliSummary(r: PerfReport, opts: SummaryOptions = {}): string {
  const on = opts.color ?? supportsColor();
  const c = (code: string, s: string) => (on ? `\x1b[${code}m${s}\x1b[0m` : s);
  const green = (s: string) => c('32', s);
  const red = (s: string) => c('31', s);
  const cyan = (s: string) => c('36', s);
  const yellow = (s: string) => c('33', s);
  const dim = (s: string) => c('2', s);
  const bold = (s: string) => c('1', s);

  const lines: string[] = [];
  const ok = r.status === 'passed';
  lines.push(
    `${ok ? green('✓') : red('✗')} ${bold(r.title)}  ${ok ? bold(green('PASSED')) : bold(red('FAILED'))}`,
    `  ${dim(`${r.crossRun ? `${r.runs!.length} runs × ` : ''}${r.iterations.warmup} warmup + ${r.iterations.measured} measured · ${(r.durationMs / 1000).toFixed(1)}s · ${r.device}`)}`,
  );
  const dl = deviceLine(r.deviceMeta);
  if (dl) lines.push(`  ${dim(`conditions: ${dl}`)}`);
  for (const n of referenceNotes(r)) lines.push(n.warn ? `  ${yellow(`⚠ ${n.text}`)}` : `  ${dim(n.text)}`);
  for (const w of [...reportWarnings(r.deviceMeta), ...(r.previousRun?.warnings ?? [])]) lines.push(`  ${yellow(`⚠ ${w}`)}`);
  for (const w of networkWarnings(r.network)) lines.push(`  ${yellow(`⚠ ${w}`)}`);
  if (r.error) lines.push('', `  ${red('error:')} ${r.error}`);
  if (r.mocks.length) lines.push('');
  for (const m of r.mocks) {
    lines.push(
      `  ${dim('mock')} ${cyan(m.route)} ${dim('→')} ${bold(String(m.items))} items ${dim(`(${m.status}, ${m.hash.slice(0, 8)})`)}`,
    );
  }
  for (const m of r.measures) {
    const measured = m.iterations.filter((i) => i.phase === 'measured').length;
    lines.push('', `  ${bold(yellow(m.name))} ${dim(`${m.iterations.length} iterations, ${measured} measured${r.metricSources?.length ? ` · real: ${r.metricSources.join(', ')}` : ''}`)}`, '');
    const cm = r.crossRun?.find((c) => c.name === m.name);
    if (cm) {
      const cell = (a: typeof cm.pooled, k: MetricKey, s: 'p50' | 'p95') => fmt(a[k][s]);
      const rows = (Object.keys(cm.pooled) as MetricKey[]).map((k) => [k, cell(cm.pooled, k, 'p50'), cell(cm.pooled, k, 'p95'), cell(cm.median, k, 'p50'), cell(cm.median, k, 'p95')]);
      const w = [0, 1, 2, 3, 4].map((i) => Math.max([6, 3, 3, 3, 3][i], ...rows.map((x) => x[i].length)));
      lines.push(dim(`    across ${cm.runs} runs        pooled                median of runs`));
      lines.push(dim(`    ${pad('metric', w[0])}  ${padL('p50', w[1])}  ${padL('p95', w[2])}  ${padL('p50', w[3])}  ${padL('p95', w[4])}`));
      for (const x of rows) lines.push(`    ${cyan(pad(x[0], w[0]))}  ${padL(x[1], w[1])}  ${dim(padL(x[2], w[2]))}  ${padL(x[3], w[3])}  ${dim(padL(x[4], w[4]))}`);
      const bl = cm.budgets.pooled;
      if (bl.length) {
        lines.push('');
        for (const [i, b] of bl.entries()) {
          const med = cm.budgets.median[i];
          const label = `${b.metric}.${b.stat} ${budgetOp(b.metric)} ${b.limit}`;
          if (b.skipped) lines.push(`    ${yellow('–')} ${label}  ${dim(`skipped: ${b.skipped}`)}`);
          else if (b.notEnforced) lines.push(`    ${yellow('–')} ${label}  ${dim(`pooled ${fmt(b.actual)}  not enforced`)}`);
          else lines.push(`    ${b.pass ? green('✓') : red('✗')} ${label}  pooled ${b.pass ? green(fmt(b.actual)) : red(fmt(b.actual))}${med && !med.skipped ? dim(`  median-of-runs ${fmt(med.actual)} ${med.pass ? '✓' : '✗'}`) : ''}`);
        }
      }
    } else if (m.aggregate) {
      const rows = Object.entries(m.aggregate).map(([k, v]) => [k, fmt(v.p50), fmt(v.p95)]);
      const w0 = Math.max(6, ...rows.map((x) => x[0].length));
      const w1 = Math.max(3, ...rows.map((x) => x[1].length));
      const w2 = Math.max(3, ...rows.map((x) => x[2].length));
      lines.push(dim(`    ${pad('metric', w0)}  ${padL('p50', w1)}  ${padL('p95', w2)}`));
      for (const [k, a, b] of rows) lines.push(`    ${cyan(pad(k, w0))}  ${padL(a, w1)}  ${dim(padL(b, w2))}`);
    }
    if (!cm && m.budgets.length) {
      lines.push('');
      const labels = m.budgets.map((b) => `${b.metric}.${b.stat} ${budgetOp(b.metric)} ${b.limit}`);
      const wl = Math.max(...labels.map((l) => l.length));
      const wa = Math.max(...m.budgets.map((b) => fmt(b.actual).length));
      m.budgets.forEach((b, i) => {
        if (b.skipped) {
          lines.push(`    ${yellow('–')} ${pad(labels[i], wl)}  ${dim(padL(fmt(b.actual), wa))}  ${dim(`skipped: ${b.skipped}`)}`);
          return;
        }
        if (b.notEnforced) {
          lines.push(`    ${yellow('–')} ${pad(labels[i], wl)}  ${dim(padL(fmt(b.actual), wa))}  ${dim('not enforced')}`);
          return;
        }
        const mark = b.pass ? green('✓') : red('✗');
        lines.push(`    ${mark} ${pad(labels[i], wl)}  ${b.pass ? green(padL(fmt(b.actual), wa)) : red(padL(fmt(b.actual), wa))}`);
      });
    }
  }
  return lines.join('\n');
}

/** Warnings about the reports of one run being shown together (different device, saver, thermal status, CPU caps). */
export function renderCompareWarnings(reports: PerfReport[], opts: SummaryOptions = {}): string {
  const on = opts.color ?? supportsColor();
  return compareWarnings(reports).map((w) => (on ? `\x1b[33m⚠ ${w}\x1b[0m` : `⚠ ${w}`)).join('\n');
}
