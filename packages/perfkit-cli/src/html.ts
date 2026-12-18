import { observerLine } from './core/metrics/lab/observer.ts';
import { describeUnmocked } from './core/metrics/lab/unmocked.ts';
import { THERMAL_NAMES } from './core/metrics/lab/state.ts';
import { budgetOp, type Aggregate, type BudgetCheck, type MetricKey } from './metrics.ts';
import { compareWarnings, deviceLine, freqLabel, outcomeLabel, reportWarnings, runDeviceNotes, valueOf, type DeviceMeta, type DeviceState, type Reading } from './device-meta.ts';
import { isProblem } from './environment-capabilities.ts';
import { compareNotes, compareRuns, defaultCompare, earlierRuns, fmtDelta, snapshotOf, type RunSnapshot, type StatDelta } from './history.ts';
import { LEGEND, METRIC_INFO, fmt, networkWarnings, planLine, referenceNotes, runsOf, type MeasureRecord, type NetworkRecord, type PerfReport, type PhaseRecord, type StepRecord } from './report.ts';

export const esc = (s: unknown) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const stepSrc = (s: StepRecord) =>
  s.kind !== 'act' ? `${s.kind}: live` : s.source === 'cache-replay' ? 'CACHE HIT' : s.source === 'cache-handoff' ? `hand-off (${s.cacheReason ?? '?'})` : `MODEL x${s.modelCalls}`;

const cacheOf = (p: PhaseRecord | null) => {
  const acts = (p?.steps ?? []).filter((s) => s.kind === 'act');
  if (!acts.length) return '';
  return acts.every((s) => s.source === 'cache-replay') ? 'hit' : 'miss';
};

/** p50/p95 per metric with the budget verdict and limit beside each value: one table per measure. Metric names carry their definition as a tooltip. */
const metricsTable = (a: Aggregate | undefined, budgets: BudgetCheck[]): string => {
  const cell = (k: MetricKey, stat: 'p50' | 'p95') => {
    const v = (a as Aggregate)[k][stat];
    const b = budgets.find((x) => x.metric === k && x.stat === stat);
    if (!b) return `<td class="n">${esc(fmt(v))}</td>`;
    const mark = b.skipped ? `<span class="badge skip" title="${esc(b.skipped)}">skipped</span>` : b.notEnforced ? `<span class="badge skip" title="${esc(b.notEnforced)}">not enforced</span>` : badge(b.pass, b.pass ? '✓' : '✗');
    return `<td class="n ${b.skipped || b.notEnforced ? '' : b.pass ? 'ok' : 'bad'}"><b>${esc(fmt(v))}</b> ${mark} <span class="mut">${budgetOp(k) === '>=' ? '≥' : '≤'} ${b.limit}</span></td>`;
  };
  const keys = Object.keys(a ?? {}) as MetricKey[];
  return `<table class="small metrics"><thead><tr><th>metric</th><th>p50</th><th>p95</th></tr></thead><tbody>${keys.map((k) => `<tr><td title="${esc(METRIC_INFO[k]?.def ?? '')}">${esc(k)} <span class="mut">${esc(METRIC_INFO[k]?.unit ?? '')}</span></td>${cell(k, 'p50')}${cell(k, 'p95')}</tr>`).join('')}</tbody></table>`;
};

const deltaCell = (d: StatDelta) => `<td class="n ${d.verdict === 'better' ? 'ok' : d.verdict === 'worse' ? 'bad' : 'mut'}">${esc(fmtDelta(d))}</td>`;

/** Compare block: pick an earlier run of this test; each choice has its table pre-rendered, so it works as a static file. */
function renderCompare(r: PerfReport, history: RunSnapshot[]): string {
  const cur = snapshotOf('', r);
  const earlier = earlierRuns(cur, history);
  if (!earlier.length) return '';
  const dflt = defaultCompare(cur, earlier);
  const label = (e: RunSnapshot) => `${e.file} · ${e.startedAt.slice(0, 16).replace('T', ' ')} · ${e.device}${e.status === 'failed' ? ' · FAILED' : ''}`;
  const tables = earlier
    .map((e, i) => {
      const notes = compareNotes(cur, e);
      const body = compareRuns(cur, e)
        .map((m) => `<h5>${esc(m.name)}</h5><table class="small"><thead><tr><th>metric</th><th>p50 now</th><th>p50 before</th><th>Δ</th><th>p95 now</th><th>p95 before</th><th>Δ</th></tr></thead><tbody>${m.rows.map((x) => `<tr><td>${esc(x.metric)}</td><td class="n">${esc(fmt(x.p50.cur))}</td><td class="n">${esc(fmt(x.p50.prev))}</td>${deltaCell(x.p50)}<td class="n">${esc(fmt(x.p95.cur))}</td><td class="n">${esc(fmt(x.p95.prev))}</td>${deltaCell(x.p95)}</tr>`).join('')}</tbody></table>`)
        .join('');
      return `<div class="cmp" data-prev="${i}"${e === dflt ? '' : ' hidden'}>${notes.map((n) => `<p class="warn">⚠ ${esc(n)}</p>`).join('')}${body || '<p class="mut">no measure in common</p>'}</div>`;
    })
    .join('');
  return `<div class="compare"><h3>Compare <label class="aggpick">with <select class="f-prev"><option value="">none</option>${earlier.map((e, i) => `<option value="${i}"${e === dflt ? ' selected' : ''}>${esc(label(e))}</option>`).join('')}</select></label></h3>${tables}</div>`;
}

const badge = (pass: boolean, text?: string) => `<span class="badge ${pass ? 'ok' : 'bad'}">${text ?? (pass ? 'PASS' : 'FAIL')}</span>`;

const phaseCell = (p: PhaseRecord | null) =>
  p === null
    ? '<span class="mut">–</span>'
    : `${badge(p.pass, p.pass ? 'pass' : 'FAIL')} ${p.ms}ms${p.error ? `<div class="err">${esc(p.error)}</div>` : ''}${
        p.steps.length
          ? `<details class="steps"><summary>${p.steps.length} step${p.steps.length > 1 ? 's' : ''}</summary>${p.steps.map((s) => `<div class="step">${esc(s.instruction.slice(0, 80))} <span class="mut">— ${esc(stepSrc(s))}, ${s.ms}ms</span></div>`).join('')}</details>`
          : ''
      }`;


const rd = <T,>(x: Reading<T> | undefined, f: (v: T) => string = String): string =>
  !x ? '<span class="mut">–</span>' : 'value' in x ? esc(f(x.value)) : `<span class="mut" title="${esc(x.unavailable)}">unavailable</span>`;

const iosStateCols: [string, (s: DeviceState) => string][] = [
  ['thermal', (s) => rd(s.thermalStatus, (v) => THERMAL_NAMES[v] ?? '?')],
  ['low power', (s) => rd(s.lowPower)],
  ['battery', (s) => `${rd(s.batteryLevel, (v) => `${v}%`)} ${rd(s.charging)}`],
  ['brightness', (s) => rd(s.brightness, (v) => `${v}%`)],
  ['free memory', (s) => rd(s.availableMemoryMb, (v) => `${v} MB`)],
  ['network', (s) => rd(s.network)],
  ['reduce motion', (s) => rd(s.reduceMotion)],
  ['screen awake', (s) => rd(s.screenAwake)],
];

const stateCols: [string, (s: DeviceState) => string][] = [
  ['thermal status', (s) => rd(s.thermalStatus)],
  ['skin °C', (s) => rd(s.skinC)],
  ['battery °C', (s) => rd(s.batteryC)],
  ['AP °C', (s) => rd(s.apC)],
  ['battery', (s) => `${rd(s.batteryLevel, (v) => `${v}%`)} ${rd(s.charging)}`],
  ['low_power', (s) => rd(s.lowPower)],
  ['brightness', (s) => rd(s.brightness, (v) => `${v}%`)],
  ['free memory', (s) => rd(s.availableMemoryMb, (v) => `${v} MB`)],
  ['network', (s) => rd(s.network)],
  ['reduce motion', (s) => rd(s.reduceMotion)],
  ['scaling_max_freq', (s) => rd(s.cpuCaps, (c) => c.map((x) => `${x.cpus} ${Math.round(x.capKhz / 1000)}/${Math.round(x.maxKhz / 1000)} MHz`).join(', '))],
];

/** Compact device block: one line, the warnings, and a collapsed table with the whole profile, state and environment. */
const notesHtml = (m: DeviceMeta | undefined): string => {
  const n = runDeviceNotes(m);
  return n.length ? `<ul class="devnotes">${n.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : '';
};

function renderDevice(m: DeviceMeta | undefined, history: string[] = [], notes = true, observer?: PerfReport['labObserver']): string {
  if (!m) return '';
  const cols = m.profile.platform === 'ios' ? iosStateCols : stateCols;
  const p = m.profile;
  const line = deviceLine(m);
  const warns = [...reportWarnings(m), ...history].map((w) => `<div class="warn">⚠ ${esc(w)}</div>`).join('');
  const profile = `<tr><th>model</th><td>${rd(p.model)}</td><th>OS</th><td>${rd(p.os)}</td><th>CPU cores</th><td>${rd(p.cpuCores)}</td><th>RAM</th><td>${rd(p.ramMb, (v) => `${v} MB`)}</td>${p.maxFps ? `<th>max fps</th><td>${rd(p.maxFps)}</td>` : ''}<th>charge protection</th><td>${rd(p.chargeProtection)}</td></tr>
<tr><th>cpuinfo_max_freq</th><td colspan="9">${rd(p.cpuMaxFreq, (c) => c.map(freqLabel).join(', '))}</td></tr>`;
  const state = m.state
    ? `<table class="small"><thead><tr><th></th>${cols.map(([h]) => `<th>${h}</th>`).join('')}</tr></thead><tbody><tr><th>before</th>${cols.map(([, f]) => `<td>${f(m.state!.before)}</td>`).join('')}</tr>${m.state.after ? `<tr><th>after</th>${cols.map(([, f]) => `<td>${f(m.state!.after!)}</td>`).join('')}</tr>` : ''}</tbody></table>`
    : `<p class="mut">state not recorded: ${esc(m.stateUnavailable ?? 'unavailable')}</p>`;
  const e = m.environment;
  const env = e
    ? `<p class="mut">environment requested <code>${esc(JSON.stringify(e.requested))}</code>, enforce <b>${esc(e.enforce)}</b>${e.note ? ` · ${esc(e.note)}` : ''}</p>${e.options.length ? `<table class="small"><thead><tr><th>option</th><th>outcome</th><th>detail</th></tr></thead><tbody>${e.options.map((o) => { const name = outcomeLabel(o); const bad = isProblem(name); const detail = o.outcome === 'checklist' || o.outcome === 'unsupported' ? o.how : [o.before, o.after].filter(Boolean).join(' → '); return `<tr><td>${esc(o.option)}${'value' in o ? ` <code>${esc(o.value)}</code>` : ''}</td><td class="${bad ? 'bad' : ''}" title="${esc(o.error ?? '')}">${esc(name)}</td><td>${esc(detail)}${o.error ? ` · ${esc(o.error)}` : ''}</td></tr>`; }).join('')}</tbody></table>` : ''}`
    : '<p class="mut">no perf.environment() declared</p>';
  return `<div class="conditions"><p class="meta">conditions: ${esc(line ?? '')}</p>${warns}${notes ? notesHtml(m) : ''}<details><summary>Device conditions</summary>${observer ? `<p class="mut">observer: ${esc(observerLine(observer))}</p>` : ''}<div class="scroll"><table class="small"><tbody>${profile}</tbody></table>${state}${env}</div></details></div>`;
}

function renderCard(r: PerfReport, history: RunSnapshot[]): string {
  const passed = r.status === 'passed';
  const budgetsTotal = r.measures.reduce((n, m) => n + m.budgets.length, 0);
  const budgetsFailed = r.measures.reduce((n, m) => n + m.budgets.filter((b) => !b.pass).length, 0);
  const budgetsNotEnforced = r.measures.reduce((n, m) => n + m.budgets.filter((b) => b.notEnforced).length, 0);
  const refNotes = referenceNotes(r).map((n) => `<p class="${n.warn ? 'warn' : 'mut'}">${n.warn ? '⚠ ' : ''}${esc(n.text)}</p>`).join('');
  const mocks = r.mocks
    .map(
      (m) =>
        `<tr><td><code>${esc(m.route)}</code></td><td>${esc(m.kind)}</td><td>${esc(m.input.slice(0, 80))}</td><td><code>${esc(m.file)}</code></td><td><code>${esc(m.hash.slice(0, 10))}</code></td><td>${m.status === 'generated' ? `generated (${(m.generateMs / 1000).toFixed(1)}s)` : 'reused'}</td><td class="n">${m.items}</td></tr>`,
    )
    .join('');
  const setupOf = (steps: StepRecord[]) => {
    const li = steps.map((s) => `<li>${esc(s.kind)} “${esc(s.instruction)}” <span class="mut">${s.ms}ms — ${esc(stepSrc(s))}</span></li>`).join('');
    return li ? `<details><summary>Setup steps (run once)</summary><ul>${li}</ul></details>` : '';
  };
  const renderMeasure = (m: MeasureRecord): string => {
      const rows = m.iterations
        .map(
          (it) =>
            `<tr class="iter ${it.phase}" data-phase="${it.phase}"><td class="n">${it.n}</td><td>${it.phase}</td><td>${phaseCell(it.run)}</td><td>${phaseCell(it.reset)}</td><td>${phaseCell(it.ready)}</td><td>${[cacheOf(it.run) && `run:${cacheOf(it.run)}`, cacheOf(it.reset) && `reset:${cacheOf(it.reset)}`].filter(Boolean).join(' ') || '–'}</td><td class="n" title="${esc(it.displayNote ?? (it.displayStart ? `from ${it.displayStart}` : ''))}">${fmt(it.metrics.initialDisplay)}</td><td class="n" title="${esc(it.displayNote ?? '')}">${fmt(it.metrics.fullDisplay)}</td><td class="n">${fmt(it.metrics.cpu)}</td><td class="n">${fmt(it.metrics.cpuTime)}</td><td class="n">${fmt(it.metrics.memory)}</td><td class="n">${fmt(it.metrics.jank)}</td><td class="n">${fmt(it.metrics.hitch)}</td><td class="n" title="${esc(it.metricsGap ?? '')}">${fmt(it.windowMs)}${it.metricsGap ? ' <b>gap</b>' : ''}${it.unmocked?.length ? ` <b title="${esc(it.unmocked.map(describeUnmocked).join('; '))}">unmocked</b>` : ''}</td><td class="n">${fmt(it.sampleCount)}</td></tr>`,
        )
        .join('');
      return `<div class="measure"><h4>measure <code>${esc(m.name)}</code></h4>
${metricsTable(m.aggregate, m.budgets)}
<details class="iters" open><summary>Iterations (<span class="shown">${m.iterations.length}</span>/${m.iterations.length})</summary><div class="scroll"><table><thead><tr><th>#</th><th>phase</th><th>run</th><th>reset</th><th>ready</th><th>cache</th><th>initialDisplay ms</th><th>fullDisplay ms</th><th title="% of one core over the samples bracketing the run">cpu %</th><th title="CPU time the app used from its start (app start tests only)">cpu ms</th><th title="peak, MB">mem MB</th><th title="% of frames that missed their deadline">jank %</th><th title="time lost to missed frames, ms per second">hitch ms/s</th><th title="wall time the cpu figure covers">window ms</th><th>samples</th></tr></thead><tbody>${rows}</tbody></table></div></details></div>`;
  };
  const allRuns = runsOf(r);
  const multi = allRuns.length > 1;
  const runsHtml = allRuns
    .map((run) => {
      const inner = `${setupOf(run.setup.steps)}${run.measures.map(renderMeasure).join('')}`;
      return multi
        ? `<div class="run"><h3>Run ${run.run + 1}/${r.plannedRuns ?? allRuns.length} ${badge(run.status === 'passed', run.status.toUpperCase())} <span class="mut">${esc(run.startedAt)} · ${(run.durationMs / 1000).toFixed(1)}s</span></h3>${run.error ? `<p class="err">error: ${esc(run.error)}</p>` : ''}${notesHtml(run.deviceMeta)}${inner}</div>`
        : inner;
    })
    .join('');
  const crossHtml = (r.crossRun ?? [])
    .map(
      (cm) =>
        `<div class="measure cross"><h4>measure <code>${esc(cm.name)}</code> across ${cm.runs} runs</h4>
<div data-agg="pooled"><h5>Pooled <span class="mut">(all measured iterations; gates the budgets)</span></h5>${metricsTable(cm.pooled, cm.budgets.pooled)}</div>
<div data-agg="median" hidden><h5>Median of runs <span class="mut">(of per-run p50 / p95)</span></h5>${metricsTable(cm.median, cm.budgets.median)}</div></div>`,
    )
    .join('');
  const crossBlock = crossHtml
    ? `<div class="crossruns"><h3>Across ${allRuns.length} runs <label class="aggpick">aggregate <select class="f-agg"><option value="pooled">pooled</option><option value="median">median of runs</option></select></label></h3>${crossHtml}</div>`
    : '';
  return `<section class="card" data-title="${esc(r.title)}" data-status="${r.status}">
<header><h2>${esc(r.title)}</h2>${badge(passed, r.status.toUpperCase())}</header>
<p class="meta"><b>${esc(planLine(r))}</b>${r.metricSources?.length ? ` · ${esc(r.metricSources.join(', '))}` : ''}${budgetsNotEnforced ? ` · budgets <b>not enforced</b>` : budgetsTotal ? ` · budgets <b class="${budgetsFailed ? 'bad' : 'ok'}">${budgetsTotal - budgetsFailed}/${budgetsTotal}</b>` : ''}</p>${refNotes}
${r.error ? `<p class="err">error: ${esc(r.error)}</p>` : ''}${renderNetwork(r.network)}${renderDevice(r.deviceMeta, r.previousRun?.warnings, runsOf(r).length < 2, r.labObserver)}
${r.mocks.length ? `<details class="mocks" open><summary>Mocks (${r.mocks.length})</summary><div class="scroll"><table><thead><tr><th>route</th><th>kind</th><th>input</th><th>fixture</th><th>hash</th><th>status</th><th>items</th></tr></thead><tbody>${mocks}</tbody></table></div></details>` : ''}
${crossBlock}${runsHtml}${renderCompare(r, history)}</section>`;
}

/** Unmocked requests of the run: the policy, a warning when one touched a measured window, and every request seen. */
function renderNetwork(n: NetworkRecord | undefined): string {
  if (!n) return '';
  const warns = networkWarnings(n).map((w) => `<p class="warn">⚠ ${esc(w)}</p>`).join('');
  const rows = n.requests.map((q) => `<tr${q.inMeasuredWindow ? ' class="bad"' : ''}><td>${esc(q.time)}</td><td>${esc(`${q.method} ${q.url}`)}</td><td class="n">${q.inFlightMs === undefined ? 'still in flight' : `${q.inFlightMs} ms`}</td><td>${q.inMeasuredWindow ? '<b>yes</b>' : 'no'}</td></tr>`).join('');
  const inside = n.requests.filter((q) => q.inMeasuredWindow).length;
  return `${warns}${rows ? `<details class="mocks"${n.flaggedIterations ? ' open' : ''}><summary>Unmocked requests: ${n.unmocked === 'passthrough' ? 'passed through' : 'blocked (503)'} · ${n.requests.length} seen, ${inside} in a measured window</summary><div class="scroll"><table><thead><tr><th>time</th><th>request</th><th>in flight</th><th>in a measured window</th></tr></thead><tbody>${rows}</tbody></table></div></details>` : `<p class="meta">unmocked requests: ${n.unmocked === 'passthrough' ? 'passed through' : 'blocked (503)'} · none seen</p>`}`;
}

export const CSS = `:root{color-scheme:light dark;--bg:#fff;--card:#f6f8fa;--fg:#1b1f24;--mut:#6a737d;--line:#d0d7de;--ok:#1a7f37;--bad:#cf222e;--okbg:#dafbe1;--badbg:#ffebe9}
@media(prefers-color-scheme:dark){:root{--bg:#0d1117;--card:#161b22;--fg:#e6edf3;--mut:#8b949e;--line:#30363d;--ok:#3fb950;--bad:#f85149;--okbg:#12261e;--badbg:#2d1214}}
*{box-sizing:border-box}body{font:14px/1.45 system-ui,sans-serif;background:var(--bg);color:var(--fg);margin:0 auto;padding:16px;max-width:1400px}
h1{margin:0 0 4px}h2{margin:0;font-size:18px}h4{margin:16px 0 4px}h5{margin:8px 0 4px;font-size:12px;text-transform:uppercase;color:var(--mut)}
.banner,.mut{color:var(--mut)}.filters{position:sticky;top:0;z-index:2;display:flex;flex-wrap:wrap;gap:12px;align-items:center;background:var(--bg);padding:8px 0;border-bottom:1px solid var(--line);margin-bottom:16px}
.filters label{display:flex;gap:6px;align-items:center;font-size:13px}select{font:inherit;padding:2px 6px;background:var(--bg);color:var(--fg);border:1px solid var(--line);border-radius:4px}
.card{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:12px 16px;margin-bottom:20px}.card>header{display:flex;gap:12px;align-items:center;flex-wrap:wrap}
.card[hidden],tr[hidden]{display:none}.meta{margin:4px 0 8px;color:var(--mut)}
.badge{display:inline-block;padding:0 8px;border-radius:10px;font-size:12px;font-weight:600}.badge.ok{color:var(--ok);background:var(--okbg)}.badge.bad{color:var(--bad);background:var(--badbg)}.badge.skip{color:var(--mut);background:rgba(127,127,127,.15)}
.warn{color:var(--bad);font-size:13px}.devnotes{font-size:12px;margin:4px 0 4px 18px;padding:0}.conditions .meta{margin:0}.ok{color:var(--ok)}.bad,.err{color:var(--bad)}.step{font-size:12px}
.scroll{overflow-x:auto}table{border-collapse:collapse;width:100%;margin:6px 0}th,td{border:1px solid var(--line);padding:3px 8px;text-align:left;vertical-align:top;white-space:nowrap}th{background:rgba(127,127,127,.08)}td.n{text-align:right;font-variant-numeric:tabular-nums}
table.small{width:auto}td .err{white-space:normal;max-width:360px}tr.warmup{opacity:.65}.cols{display:flex;gap:32px;flex-wrap:wrap}
.compare{border-top:2px solid var(--line);margin-top:16px;padding-top:4px}.compare h3{font-size:15px;margin:8px 0}[data-prev][hidden]{display:none}.legend{font-size:12px;color:var(--mut);margin:4px 0 8px}th[title],td[title]{cursor:help}.run{border-top:2px solid var(--line);margin-top:16px;padding-top:4px}.run h3,.crossruns h3{font-size:15px;margin:8px 0}.aggpick{font-size:12px;font-weight:400;margin-left:12px}[data-agg][hidden]{display:none}
summary{cursor:pointer;font-weight:600;margin:6px 0}code{background:rgba(127,127,127,.15);padding:0 4px;border-radius:3px}.empty{color:var(--mut);display:none}`;

const SCRIPT = `(function(){
var $=function(s,r){return Array.prototype.slice.call((r||document).querySelectorAll(s))};
var t=document.getElementById('f-test'),s=document.getElementById('f-status'),p=document.getElementById('f-phase');
var titles=$('.card').map(function(c){return c.dataset.title});
titles.forEach(function(x){var o=document.createElement('option');o.value=x;o.textContent=x;t.appendChild(o)});
function apply(){
  var shown=0;
  $('.card').forEach(function(c){
    var ok=(!t.value||c.dataset.title===t.value)&&(!s.value||c.dataset.status===s.value);
    c.hidden=!ok;if(ok)shown++;
    $('tr.iter',c).forEach(function(r){r.hidden=!!p.value&&r.dataset.phase!==p.value});
    $('details.iters',c).forEach(function(d){var n=$('tr.iter',d).filter(function(r){return !r.hidden}).length;d.querySelector('.shown').textContent=n});
  });
  document.getElementById('empty').style.display=shown?'none':'block';
  document.getElementById('count').textContent=shown+'/'+titles.length+' tests';
}
[t,s,p].forEach(function(e){e.addEventListener('change',apply)});apply();
$('.f-prev').forEach(function(sel){sel.addEventListener('change',function(){
  $('[data-prev]',sel.closest('.compare')).forEach(function(d){d.hidden=d.dataset.prev!==sel.value})
})});
$('.f-agg').forEach(function(sel){sel.addEventListener('change',function(){
  $('[data-agg]',sel.closest('.crossruns')).forEach(function(d){d.hidden=d.dataset.agg!==sel.value});
})});
})();`;

export function renderHtml(reports: PerfReport[], history: RunSnapshot[] = []): string {
  const failed = reports.filter((r) => r.status === 'failed').length;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Perf report</title><style>${CSS}</style></head><body>
<h1>Perf report <span class="meta">${reports.length} test${reports.length === 1 ? '' : 's'}, ${failed ? `<span class="bad">${failed} failed</span>` : '<span class="ok">all passed</span>'}</span></h1>
<p class="legend">${esc(LEGEND)}</p>
${compareWarnings(reports).map((w) => `<p class="warn">⚠ ${esc(w)}</p>`).join('')}
<div class="filters"><label>Test <select id="f-test"><option value="">all</option></select></label>
<label>Status <select id="f-status"><option value="">all</option><option value="passed">passed</option><option value="failed">failed</option></select></label>
<label>Iteration phase <select id="f-phase"><option value="">all</option><option value="warmup">warmup</option><option value="measured">measured</option></select></label>
<span class="mut" id="count"></span></div>
${reports.map((r) => renderCard(r, history)).join('')}<p class="empty" id="empty">No tests match the filters.</p>
<script>${SCRIPT}</script></body></html>`;
}
