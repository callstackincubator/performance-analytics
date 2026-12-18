/**
 * Terminal output of `perfkit-cli compare`: boxed header, one status line per step, one line per launch, and the result table.
 * Pure string builders (a `Paint` decides colour), so tests render them colourless from a fake `CompareSummary`.
 */
import { describeSide, MIN_ABS_DELTA, type CompareSummary, type MeasureVerdict, type MetricVerdict, type StatRow, type Verdict } from './compare.ts';
import { isInformational } from './compare-settings.ts';
import type { MetricKey } from './metrics.ts';
import { supportsColor } from './summary.ts';

export const MAX_WIDTH = 100;

export type Style = 'red' | 'green' | 'yellow' | 'cyan' | 'magenta' | 'dim' | 'bold';
export type Paint = (style: Style | Style[], text: string) => string;

const CODES: Record<Style, number> = { bold: 1, dim: 2, red: 31, green: 32, yellow: 33, magenta: 35, cyan: 36 };

/** Colour only when `on`; escape codes are written by hand (the same approach as summary.ts), no dependency. */
export const painter = (on: boolean): Paint => (style, text) => (on ? [style].flat().reduce((t, s) => `\x1b[${CODES[s]}m${t}\x1b[0m`, text) : text);

/** Colour is off when the stream is not a TTY, with NO_COLOR, and with `--json`. */
export const colorFor = (stream: { isTTY?: boolean }, json: boolean, env: NodeJS.ProcessEnv = process.env): boolean => !json && supportsColor(env, Boolean(stream.isTTY));

const padR = (s: string, n: number) => s + ' '.repeat(Math.max(0, n - s.length));
const padL = (s: string, n: number) => ' '.repeat(Math.max(0, n - s.length)) + s;

/** Shortens to `n` characters with an ellipsis. */
export const ellipsize = (s: string, n: number): string => (s.length <= n ? s : n <= 1 ? '…'.slice(0, n) : `${s.slice(0, n - 1)}…`);

export const sideColor = (side: 'base' | 'head'): Style => (side === 'base' ? 'magenta' : 'cyan');

export const formatDuration = (ms: number): string => {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`;
};

type HeaderInfo = Pick<CompareSummary, 'base' | 'head' | 'platform' | 'alternations'> & { device?: string; auto?: { min: number; max: number } };

/** Boxed header: base, head, device and launches per side. */
export function renderHeader(h: HeaderInfo, paint: Paint): string[] {
  const rows: [string, string, string?][] = [
    ['base', describeSide(h.base), sideColor('base')],
    ['head', `${describeSide(h.head)}${h.head.dirty ? ' + uncommitted' : ''}`, sideColor('head')],
    ['device', `${h.device ?? 'default device'} (${h.platform})`],
    ['launches', h.auto ? `${h.auto.min} to ${h.auto.max} per side, interleaved (ABAB), stops when decided` : `${h.alternations} per side, interleaved (ABAB)`],
  ];
  const w = Math.min(MAX_WIDTH - 4, Math.max(...rows.map(([k, v]) => 9 + v.length), 'perfkit-cli compare'.length));
  const line = (plain: string, colored: string) => `${paint('dim', '│')} ${colored}${' '.repeat(Math.max(0, w - plain.length))} ${paint('dim', '│')}`;
  const out = [paint('dim', `╭${'─'.repeat(w + 2)}╮`), line('perfkit-cli compare', paint('bold', 'perfkit-cli compare'))];
  for (const [k, v, color] of rows) {
    const value = ellipsize(v, w - 9);
    out.push(line(`${padR(k, 9)}${value}`, `${paint('dim', padR(k, 9))}${color ? paint(color as Style, value) : value}`));
  }
  out.push(paint('dim', `╰${'─'.repeat(w + 2)}╯`));
  return out;
}

/** A finished step: `✓ building head  94s  <dim log path>`. */
export function stepLine(ok: boolean | 'skip' | 'warn', label: string, paint: Paint, opts: { ms?: number; detail?: string } = {}): string {
  const sym = ok === true ? paint('green', '✓') : ok === false ? paint('red', '✗') : ok === 'warn' ? paint('yellow', '⚠') : paint('dim', '○');
  const time = opts.ms === undefined ? '' : `  ${paint('dim', formatDuration(opts.ms))}`;
  return `${sym} ${label}${time}${opts.detail ? `  ${paint('dim', opts.detail)}` : ''}`;
}

/** A launch that is running (`pending`) or finished: `[1/4] base #1 ✓ 34s  20 iterations`. `total` is null in auto mode (the count is not known; `…`). */
export function launchLine(i: number, total: number | null, side: 'base' | 'head', n: number, paint: Paint, done?: { ok: boolean; ms: number; detail?: string }): string {
  const tag = paint('dim', `[${padL(String(i), total === null ? 2 : String(total).length)}/${total ?? '…'}]`);
  const who = paint(['bold', sideColor(side)], `${side} #${n}`);
  if (!done) return `${tag} ${who} ${paint('dim', '⠿ running…')}`;
  return `${tag} ${who} ${done.ok ? paint('green', '✓') : paint('red', '✗')} ${formatDuration(done.ms)}${done.detail ? `  ${paint('dim', done.detail)}` : ''}`;
}

const signed = (n: number, d = 1) => `${n > 0 ? '+' : ''}${Math.round(n * 10 ** d) / 10 ** d}`;
export const LABEL: Record<Verdict, string> = { regression: 'REGRESSION', improvement: 'improved', same: 'same', inconclusive: 'unclear', informational: 'info', 'n/a': 'n/a' };
const VERDICT_STYLE: Record<Verdict, Style[]> = { regression: ['bold', 'red'], improvement: ['green'], inconclusive: ['yellow'], same: ['dim'], informational: ['dim'], 'n/a': ['dim'] };

const value = (v: number | null, unit: string) => (v === null ? 'n/a' : `${v}${unit ? ` ${unit}` : ''}`);
const change = (s: StatRow, unit: string) => (s.delta === null ? 'n/a' : s.pct === null ? `${signed(s.delta, 2)}${unit ? ` ${unit}` : ''}` : `${signed(s.pct)}%`);
const interval = (s: StatRow, unit: string) => (s.ci ? `${signed(s.ci.lo)}…${signed(s.ci.hi)}${s.ciUnit === 'pct' ? '%' : unit ? ` ${unit}` : ''}` : 'n/a');

/**
 * What an unclear row's interval had to stay inside to be proven `same` (see `provenSame`): its margin in percent, or the metric's unit floor
 * where that applies and is the wider of the two. Null for other verdicts and for summaries saved before margins were recorded.
 */
export function sameNeeds(x: MetricVerdict): string | null {
  if (x.verdict !== 'inconclusive' || x.sameMargin === undefined || x.p50.delta === null) return null;
  const floor = `±${MIN_ABS_DELTA[x.metric]}${x.unit ? ` ${x.unit}` : ''}`;
  if (x.p50.ciUnit === 'abs') return floor;
  const floorPct = x.p50.base ? (MIN_ABS_DELTA[x.metric] / Math.abs(x.p50.base)) * 100 : 0;
  return Math.abs(x.p50.delta) < MIN_ABS_DELTA[x.metric] && floorPct > x.sameMargin ? floor : `±${x.sameMargin}%`;
}

/** `±5%; cpu ±12.5%, jank ±10%`: the `same` margin, and the metrics whose margin differs from the threshold. Null in older summaries. */
export function sameMarginsText(t: CompareSummary['threshold']): string | null {
  if (!t.sameMargin) return null;
  const wider = Object.entries(t.sameMargin).filter(([k, m]) => m !== t.pct && !isInformational(k as MetricKey));
  return `±${t.pct}%${wider.length ? `; ${wider.map(([k, m]) => `${k} ±${m}%`).join(', ')}` : ''}`;
}

const rangeCell = (x: MetricVerdict) => {
  const needs = sameNeeds(x);
  return needs ? `${interval(x.p50, x.unit)} (needs ${needs})` : interval(x.p50, x.unit);
};

export const HEAD = ['verdict', 'metric', 'base p50', 'head p50', 'Δ p50', '95% range', 'p95 Δ'];
/** Auto mode: intervals are 99.5% when decided early, 95% otherwise, and a last column says when each verdict was decided. */
export const AUTO_HEAD = ['verdict', 'metric', 'base p50', 'head p50', 'Δ p50', 'range', 'p95 Δ', 'decided'];

/** Whether any metric carries a `decidedAt` (auto mode): the table then has a last `decided` column. */
export const isAuto = (measures: MeasureVerdict[]): boolean => measures.some((m) => m.metrics.some((x) => x.decidedAt !== undefined));

/** The cells of one metric row, in the order of HEAD / AUTO_HEAD; `label` is the verdict text (the terminal and markdown renderers differ only there). */
export const metricCells = (x: MetricVerdict, auto: boolean, label: string): string[] => [label, x.metric, value(x.p50.base, x.unit), value(x.p50.head, x.unit), change(x.p50, x.unit), rangeCell(x), change(x.p95, x.unit), ...(auto ? [x.decidedAt == null ? '' : `(decided at ${x.decidedAt})`] : [])];

/**
 * The result table, grouped by test: a heading line `test › measure` per group, then one row per metric, with rules around the header and each group. Rows never exceed `width`
 * columns; long headings are shortened with an ellipsis.
 */
export function renderTable(measures: MeasureVerdict[], paint: Paint, width = MAX_WIDTH): string[] {
  const groups = measures.filter((m) => m.metrics.length);
  const auto = isAuto(groups);
  const HEAD_ROW = auto ? AUTO_HEAD : HEAD;
  const rows = groups.flatMap((m) => m.metrics.map((x) => metricCells(x, auto, LABEL[x.verdict])));
  if (!rows.length) return [paint('dim', 'no metric was compared')];
  const w = HEAD_ROW.map((h, c) => Math.max(h.length, ...rows.map((r) => r[c].length)));
  const numeric = new Set([2, 3, 4, 5, 6]);
  const fit = (cells: string[]) => cells.map((t, c) => (numeric.has(c) ? padL(t, w[c]) : padR(t, w[c]))).join('  ').trimEnd();
  const rule = paint('dim', '─'.repeat(Math.min(width, fit(HEAD_ROW).length)));
  const out = [rule, paint('dim', fit(HEAD_ROW)), rule];
  let r = 0;
  for (const [gi, m] of groups.entries()) {
    out.push(paint('bold', ellipsize(`${m.title} › ${m.measure}`, width)), rule);
    for (const x of m.metrics) {
      const cells = rows[r++];
      const text = cells.map((t, c) => (numeric.has(c) ? padL(t, w[c]) : padR(t, w[c])));
      text[0] = paint(VERDICT_STYLE[x.verdict], text[0]);
      text[4] = x.verdict === 'regression' ? paint('red', text[4]) : x.verdict === 'improvement' ? paint('green', text[4]) : text[4];
      text[6] = paint('dim', text[6]);
      if (auto) text[7] = paint('dim', text[7].trimEnd());
      out.push(text.join('  ').trimEnd());
    }
    out.push(rule);
  }
  return out;
}

/** Totals, what the exit code means, and where compare.json is. */
export function renderFooter(s: Pick<CompareSummary, 'counts' | 'verdict'> & Partial<Pick<CompareSummary, 'adaptive' | 'alternations' | 'measures'>>, samples: { base: number; head: number } | undefined, summaryPath: string, paint: Paint, htmlPath?: string): string[] {
  const c = s.counts;
  const part = (n: number, label: string, style: Style) => paint(n ? style : 'dim', `${n} ${label}`);
  const totals = [part(c.regression, c.regression === 1 ? 'regression' : 'regressions', 'red'), part(c.inconclusive, 'unclear', 'yellow'), part(c.improvement, 'improved', 'green'), part(c.same, 'same', 'dim')].join(paint('dim', ' · '));
  const exit = c.regression ? paint(['bold', 'red'], `${c.regression === 1 ? '1 regression' : `${c.regression} regressions`} → exit 1`) : paint(['bold', 'green'], 'no regression → exit 0');
  const a = s.adaptive;
  const auto = a ? [paint('dim', `${s.alternations} ${s.alternations === 1 ? 'pair' : 'pairs'} run (min ${a.min}, max ${a.max}) · stopped: ${a.stop} · ranges are ${Math.round(a.interimConfidence * 1000) / 10}% when decided early, 95% at max`)] : [];
  const info = [...new Set((s.measures ?? []).flatMap((m) => m.metrics).filter((x) => x.verdict === 'informational').map((x) => x.metric))];
  const note = info.length ? [paint('dim', `${info.join(', ')} ${info.length === 1 ? 'is' : 'are'} informational (unstable); ${info.length === 1 ? 'it' : 'they'} never ${info.length === 1 ? 'counts' : 'count'} as a regression`)] : [];
  return [totals + (samples ? paint('dim', `  (${samples.base}/${samples.head} measured iterations)`) : ''), ...auto, ...note, exit, `${paint('dim', 'summary:')} ${summaryPath}`, ...(htmlPath ? [`${paint('dim', 'report:')}  ${htmlPath}`] : [])];
}

/** Everything printed on stdout after the launches. */
export function renderResult(s: CompareSummary, samples: { base: number; head: number } | undefined, summaryPath: string, paint: Paint, htmlPath?: string): string[] {
  const out = ['', ...renderTable(s.measures, paint), ''];
  if (s.warnings.length) out.push(...s.warnings.map((w) => paint('yellow', `⚠ ${w}`)), '');
  return [...out, ...renderFooter(s, samples, summaryPath, paint, htmlPath)];
}

export type Progress = ReturnType<typeof progress>;

/** Progress on stderr. On a colour TTY the running line is rewritten in place when the step ends; elsewhere only finished lines print. */
export function progress(stream: { isTTY?: boolean; write(s: string): unknown }, paint: Paint, live: boolean) {
  const inPlace = live && Boolean(stream.isTTY);
  let open = false;
  return {
    paint,
    line: (s: string) => {
      if (open) stream.write('\r\x1b[2K');
      open = false;
      stream.write(`${s}\n`);
    },
    /** Shows a running line (TTY only) that the next `line` replaces. */
    running: (s: string) => {
      if (!inPlace) return;
      stream.write(s);
      open = true;
    },
  };
}
