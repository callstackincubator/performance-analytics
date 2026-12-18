/**
 * Self-contained HTML report of a compare.json (`index.html` next to it): header, per-test verdict table and, per metric, the p50 of every launch
 * in ABAB order so drift is visible, with links to each launch's own run report. Styling is the run report's (html.ts); no external assets.
 */
import { describeSide, failedOnHead, type CompareSummary, type MetricVerdict, type SideInfo, type Verdict } from './compare.ts';
import { AUTO_HEAD, exitMeaning, HEAD, isAuto, LABEL, metricCells, outcomeLine } from './compare-ui.ts';
import { CSS, esc } from './html.ts';

const EXTRA_CSS = `.badge.warn{color:#9a6700;background:rgba(210,153,34,.18)}.base{color:#a371f7}.head{color:#0969da}@media(prefers-color-scheme:dark){.head{color:#58a6ff}}
.verdict-regression{color:var(--bad);font-weight:600}.verdict-improvement{color:var(--ok)}.verdict-inconclusive{color:#9a6700}.verdict-same,.verdict-informational,.verdict-n\\/a{color:var(--mut)}
td.sep,th.sep{border-left:3px solid var(--line)}.launchlinks{font-size:12px;margin:4px 0}.hdr{display:grid;grid-template-columns:max-content 1fr;gap:2px 16px;margin:8px 0}.hdr dt{color:var(--mut)}.hdr dd{margin:0}`;

const BADGE: Record<Verdict, string> = { regression: 'bad', improvement: 'ok', same: 'skip', inconclusive: 'warn', informational: 'skip', 'n/a': 'skip' };
const refAt = (r: SideInfo) => `<code>${esc(describeSide(r))}</code>`;

/** Per launch p50s of one metric, in launch order: one cell per launch, base and head coloured apart. */
function launchRow(x: MetricVerdict, order: { side: 'base' | 'head'; n: number }[]): string {
  const cells = order.map((l) => {
    const v = x.launches?.find((y) => y.side === l.side && y.n === l.n);
    return `<td class="n ${l.side}">${v ? esc(v.p50) : '<span class="mut">–</span>'}</td>`;
  });
  return `<tr><td>${esc(x.metric)} <span class="mut">${esc(x.unit)}</span></td>${cells.join('')}</tr>`;
}

export function renderCompareHtml(s: CompareSummary): string {
  const a = s.adaptive;
  const c = s.counts;
  const exit = exitMeaning(s);
  const order = s.launches ?? [];
  const groups = s.measures.filter((m) => m.metrics.length);
  const auto = isAuto(groups);
  const head = auto ? AUTO_HEAD : HEAD;
  const launchesText = a ? `${s.alternations} ${s.alternations === 1 ? 'pair' : 'pairs'} (auto, min ${a.min}, max ${a.max}), stopped: ${a.stop}, interleaved (ABAB)` : `${s.alternations} per side, interleaved (ABAB)`;
  const decided = auto ? [...new Set(groups.flatMap((m) => m.metrics.map((x) => x.decidedAt)).filter((n): n is number => typeof n === 'number'))].sort((p, q) => p - q) : [];
  const info = [...new Set(s.measures.flatMap((m) => m.metrics).filter((x) => x.verdict === 'informational').map((x) => x.metric))];
  const verdictTable = (m: (typeof groups)[number]) =>
    `<div class="scroll"><table><thead><tr>${head.map((h, i) => `<th${i >= 2 && i <= 6 ? ' class="n" style="text-align:right"' : ''}>${esc(h)}</th>`).join('')}</tr></thead><tbody>${m.metrics
      .map((x) => {
        const cells = metricCells(x, auto, LABEL[x.verdict]);
        return `<tr><td><span class="badge ${BADGE[x.verdict]}">${esc(cells[0])}</span></td>${cells.slice(1).map((t, i) => `<td class="${i >= 1 && i <= 5 ? 'n' : ''}${i === 3 && x.verdict === 'regression' ? ' bad' : i === 3 && x.verdict === 'improvement' ? ' ok' : ''}">${esc(t)}</td>`).join('')}</tr>`;
      })
      .join('')}</tbody></table></div>`;
  const launchTable = (m: (typeof groups)[number]) =>
    order.length
      ? `<h5>p50 per launch, in the order they ran</h5><div class="scroll"><table class="small"><thead><tr><th>metric</th>${order.map((l, i) => `<th class="${l.side}${i > 0 && l.side === 'base' ? ' sep' : ''}">${l.side} #${l.n}</th>`).join('')}</tr></thead><tbody>${m.metrics.map((x) => launchRow(x, order)).join('')}</tbody></table></div>`
      : '';
  const cards = groups
    .map((m) => {
      const worst = m.metrics.some((x) => x.verdict === 'regression') ? 'regression' : m.metrics.some((x) => x.verdict === 'inconclusive') ? 'inconclusive' : m.metrics.some((x) => x.verdict === 'improvement') ? 'improvement' : 'same';
      return `<section class="card" data-title="${esc(m.title)}"><header><h2>${esc(m.title)} <span class="mut">› ${esc(m.measure)}</span></h2><span class="badge ${BADGE[worst]}">${esc(LABEL[worst])}</span></header>${verdictTable(m)}${launchTable(m)}</section>`;
    })
    .join('');
  const notCompared = [...failedOnHead(s).map((t) => `<p class="verdict-regression">✗ ${esc(outcomeLine(t))}</p>`), ...(s.tests ?? []).filter((t) => t.status === 'could-not-run').map((t) => `<p class="warn">○ ${esc(outcomeLine(t))}</p>`)].join('');
  const links = order.length ? `<p class="launchlinks">Launch reports: ${order.map((l) => `<a class="${l.side}" href="${esc(l.report)}">${l.side} #${l.n}</a>`).join(' · ')}</p>` : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Compare report</title><style>${CSS}${EXTRA_CSS}</style></head><body>
<h1>Compare report <span class="badge ${exit.code ? 'bad' : 'ok'}">${esc(exit.text)}</span></h1>
<dl class="hdr"><dt>base</dt><dd class="base">${refAt(s.base)}</dd><dt>head</dt><dd class="head">${refAt(s.head)}${s.head.dirty ? ' + uncommitted' : ''}</dd><dt>device</dt><dd>${esc(s.device ?? 'default device')} (${esc(s.platform)})</dd><dt>alternations</dt><dd>${esc(launchesText)}</dd>${decided.length ? `<dt>decided at</dt><dd>${esc(decided.map((n) => `pair ${n}`).join(', '))}</dd>` : ''}<dt>threshold</dt><dd>${s.threshold.pct}% on ${esc(s.threshold.stat)}, ${Math.round(s.threshold.confidence * 100)}% interval${a ? `, ${Math.round(a.interimConfidence * 1000) / 10}% when decided early` : ''}</dd></dl>
<p><b>${c.regression} regression${c.regression === 1 ? '' : 's'}</b> · ${c.inconclusive} unclear · ${c.improvement} improved · ${c.same} same${s.iterations ? ` <span class="mut">(${s.iterations.base}/${s.iterations.head} measured iterations)</span>` : ''}</p>
${info.length ? `<p class="mut">${esc(info.join(', '))} ${info.length === 1 ? 'is' : 'are'} informational (unstable): shown, never judged, never a regression.</p>` : ''}${notCompared}${s.warnings.map((w) => `<p class="warn">⚠ ${esc(w)}</p>`).join('')}${links}
${cards || '<p class="mut">no metric was compared</p>'}
</body></html>`;
}
