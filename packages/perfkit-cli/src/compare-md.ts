/**
 * Markdown rendering of a saved compare.json (`perfkit-cli compare show --format md`): for agents to paste into a chat and, later, for CI pull request comments.
 * Pure function of the summary; the columns are the terminal table's (compare-ui.ts).
 */
import { describeSide, failedOnHead, type CompareSummary, type SideInfo, type Verdict } from './compare.ts';
import { AUTO_HEAD, exitMeaning, HEAD, isAuto, metricCells, outcomeLine } from './compare-ui.ts';

export const MARKER: Record<Verdict, string> = {
  regression: '🔴 REGRESSION',
  inconclusive: '🟡 unclear',
  improvement: '🟢 improved',
  same: '⚪ same',
  informational: 'ℹ️ info',
  'n/a': 'n/a',
};

const cell = (t: string) => t.replace(/\|/g, '\\|');
const row = (cells: string[]) => `| ${cells.map(cell).join(' | ')} |`;
const refAt = (r: SideInfo) => `\`${describeSide(r)}\``;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function renderMarkdown(s: CompareSummary): string {
  const a = s.adaptive;
  const c = s.counts;
  const launches = a ? `${plural(s.alternations, 'pair')} run per side (auto, min ${a.min}, max ${a.max}), stopped: ${a.stop}` : `${s.alternations} per side, interleaved (ABAB)`;
  const out = [
    `## perfkit-cli compare: ${exitMeaning(s).code ? '🔴 regression' : '🟢 no regression'}`,
    '',
    `- **base** ${refAt(s.base)}`,
    `- **head** ${refAt(s.head)}${s.head.dirty ? ' + uncommitted' : ''}`,
    `- **device** ${s.device ?? 'default device'} (${s.platform})`,
    `- **launches** ${launches}`,
  ];
  const groups = s.measures.filter((m) => m.metrics.length);
  const auto = isAuto(groups);
  const head = auto ? AUTO_HEAD : HEAD;
  if (!groups.length) out.push('', 'no metric was compared');
  for (const m of groups) {
    out.push('', `### ${m.title} › ${m.measure}`, '', row(head), row(head.map((_, i) => (i >= 2 && i <= 6 ? '---:' : '---'))));
    for (const x of m.metrics) out.push(row(metricCells(x, auto, MARKER[x.verdict])));
  }
  const notRun = (s.tests ?? []).filter((t) => t.status === 'could-not-run');
  if (failedOnHead(s).length || notRun.length) out.push('', '### Not compared', '', ...failedOnHead(s).map((t) => `- 🔴 ${outcomeLine(t)}`), ...notRun.map((t) => `- 🟡 ${outcomeLine(t)}`));
  if (s.warnings.length) out.push('', ...s.warnings.map((w) => `> ⚠ ${w}`));
  const totals = `${c.regression ? '🔴 ' : ''}${plural(c.regression, 'regression')} · 🟡 ${c.inconclusive} unclear · 🟢 ${c.improvement} improved · ⚪ ${c.same} same`;
  const info = [...new Set(s.measures.flatMap((m) => m.metrics).filter((x) => x.verdict === 'informational').map((x) => x.metric))];
  out.push('', totals + (s.iterations ? ` (${s.iterations.base}/${s.iterations.head} measured iterations)` : ''));
  if (info.length) out.push('', `ℹ️ ${info.join(', ')} ${info.length === 1 ? 'is informational (unstable); it never counts' : 'are informational (unstable); they never count'} as a regression.`);
  out.push('', `**${exitMeaning(s).text}**`, '');
  return out.join('\n');
}
