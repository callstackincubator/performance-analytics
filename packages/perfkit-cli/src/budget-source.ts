/**
 * `perfkit-cli budget capture`, the source editing: writes `perf.budget(...)` and `perf.device(...)` calls into a contract file with the
 * TypeScript parser, as text splices, so formatting and comments outside the edited calls stay byte for byte.
 *
 * Where things go (see README "Capturing budgets"):
 * - A metric that already has a budget for the platform is edited where it is declared (the nearest `perf.budget` of the test's scope chain).
 * - A metric without one gets a new `perf.budget` in the test's OWN scope (its innermost `perf.describe`, else the file), before the first test of that scope.
 * - `perf.device` goes where the budgets go (the outermost scope written), or is edited where it is declared.
 * - A scoped call applies to every test under it. So a call is only written when every test it reaches is part of this capture and
 *   measured the same value; otherwise nothing is written and the message says which tests share it. Put those tests in their own
 *   `perf.describe` (or capture them one at a time) to give each its own numbers.
 */
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type * as TS from 'typescript';
import { mergeBudgetValue, type BudgetValue, type Captured, type Limits } from './budget-capture.ts';
import { METRIC_KEYS, type MetricKey } from './metrics.ts';
import type { DevicePlatform, ReferenceSpec } from './reference-device.ts';

export type TsApi = typeof TS;

/** The `typescript` of the project being edited (React Native projects have one), else the one next to perfkit-cli. */
export function loadTypescript(root: string): TsApi {
  for (const from of [join(root, 'package.json'), import.meta.url]) {
    try {
      return createRequire(from)('typescript') as TsApi;
    } catch {}
  }
  throw new Error("budget capture reads and edits the contract with the TypeScript parser, but 'typescript' is not installed: add it as a devDependency (npm i -D typescript)");
}

export type SourceTest = { title: string; site: { line: number; col: number } };
export type CaptureTest = SourceTest & {
  /** What this test measured (limits with headroom); metrics with no data are absent. */
  limits: Captured;
  /** Write this reference for the capture platform (new or replacing); absent = leave perf.device alone. */
  reference?: ReferenceSpec;
};
export type EditPlan = {
  platform: DevicePlatform;
  /** The tests this capture measured. */
  captured: CaptureTest[];
  /** Every test registered in the file (captured or not): the ones a scoped call would also reach. */
  all: SourceTest[];
  /** First line of the comment above newly written calls. */
  comment: string;
};
export type EditResult = { text: string; changes: string[] } | { problems: string[] };

type Edit = { start: number; end: number; text: string };
type Scope = { node: TS.Node; parent?: Scope; statements: readonly TS.Statement[]; label: string };
type Cfg = { call: TS.CallExpression; scope: Scope; index: number; tag?: DevicePlatform };
type Chain = { scope: Scope; index: number }[];

const q = (s: string) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
const limitsText = (l: Limits) => `{ p50: ${l.p50}, p95: ${l.p95} }`;
export const referenceText = (r: ReferenceSpec) => `{ name: ${q(r.name)}, kind: ${q(r.kind)}${r.os ? `, os: ${q(r.os)}` : ''} }`;
const other = (p: DevicePlatform): DevicePlatform => (p === 'ios' ? 'android' : 'ios');

export function editContract(ts: TsApi, source: string, plan: EditPlan, fileLabel = 'contract'): EditResult {
  const sf = ts.createSourceFile(fileLabel, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const problems: string[] = [];
  const lineOf = (n: TS.Node) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;

  const isPerf = (n: TS.Node, member?: string): n is TS.CallExpression => {
    if (!ts.isCallExpression(n)) return false;
    const e = n.expression;
    if (member === undefined) return ts.isIdentifier(e) && e.text === 'perf';
    return ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.expression) && e.expression.text === 'perf' && e.name.text === member;
  };
  const strOf = (n: TS.Node | undefined) => (n && ts.isStringLiteralLike(n) ? n.text : undefined);
  const callback = (c: TS.CallExpression): TS.Block | undefined => {
    const f = c.arguments[c.arguments.length - 1];
    return f && (ts.isArrowFunction(f) || ts.isFunctionExpression(f)) && ts.isBlock(f.body) ? f.body : undefined;
  };

  // ---- scopes
  const scopes = new Map<TS.Node, Scope>();
  const scopeOf = (node: TS.Node): Scope => {
    let s = scopes.get(node);
    if (s) return s;
    if (ts.isSourceFile(node)) s = { node, statements: node.statements, label: 'the file' };
    else {
      const call = node.parent.parent as TS.CallExpression; // block <- function <- call
      s = { node, statements: (node as TS.Block).statements, label: `perf.describe(${q(strOf(call.arguments[0]) ?? '…')})` };
      s.parent = enclosing(call);
    }
    scopes.set(node, s);
    return s;
  };
  /** The scope a node sits in: the nearest `perf.describe` callback block above it, else the file. */
  const enclosing = (node: TS.Node): Scope => {
    for (let n: TS.Node | undefined = node.parent; n; n = n.parent) {
      if (ts.isSourceFile(n)) return scopeOf(n);
      if (ts.isBlock(n) && n.parent && (ts.isArrowFunction(n.parent) || ts.isFunctionExpression(n.parent)) && n.parent.parent && isPerf(n.parent.parent, 'describe') && callback(n.parent.parent) === n) return scopeOf(n);
    }
    return scopeOf(sf);
  };
  const indexIn = (scope: Scope, node: TS.Node): number => {
    for (let n: TS.Node = node; n.parent; n = n.parent) if (n.parent === scope.node) return scope.statements.indexOf(n as TS.Statement);
    return -1;
  };

  // ---- find tests
  const calls: TS.CallExpression[] = [];
  const find = (n: TS.Node) => {
    if (isPerf(n)) calls.push(n);
    ts.forEachChild(n, find);
  };
  find(sf);
  const callAt = (t: SourceTest): TS.CallExpression | undefined => {
    if (t.site.line < 1 || t.site.line > sf.getLineStarts().length) return undefined;
    const pos = sf.getPositionOfLineAndCharacter(t.site.line - 1, t.site.col - 1);
    return calls.filter((c) => c.expression.getStart(sf) <= pos && pos < c.expression.end).sort((a, b) => b.getStart(sf) - a.getStart(sf))[0];
  };
  const chainOf = (c: TS.CallExpression): Chain => {
    const out: Chain = [];
    for (let s: Scope | undefined = enclosing(c); s; s = s.parent) out.push({ scope: s, index: indexIn(s, c) });
    return out;
  };
  type Located = { test: SourceTest; call: TS.CallExpression; chain: Chain };
  const locate = (t: SourceTest): Located | undefined => {
    const call = callAt(t);
    if (!call) {
      problems.push(`${t.title}: could not find its perf(...) call at line ${t.site.line}, column ${t.site.col} of the file (is the file edited since the run?)`);
      return undefined;
    }
    return { test: t, call, chain: chainOf(call) };
  };
  const allLocated = plan.all.map(locate).filter((x): x is Located => !!x);
  const located = new Map(allLocated.map((l) => [l.test.title + '@' + l.test.site.line + ':' + l.test.site.col, l]));
  const key = (t: SourceTest) => t.title + '@' + t.site.line + ':' + t.site.col;
  const capLocated = plan.captured.map((c) => ({ cap: c, loc: located.get(key(c)) ?? locate(c) })).filter((x): x is { cap: CaptureTest; loc: Located } => !!x.loc);
  if (problems.length) return { problems };

  // ---- config calls per scope
  const cfgCache = new Map<Scope, { budgets: Map<string, Cfg[]>; devices: Cfg[] }>();
  const configOf = (scope: Scope) => {
    let c = cfgCache.get(scope);
    if (c) return c;
    c = { budgets: new Map(), devices: [] };
    scope.statements.forEach((st, index) => {
      if (!ts.isExpressionStatement(st) || !ts.isCallExpression(st.expression)) return;
      const call = st.expression;
      const add = (cc: TS.CallExpression, tag?: DevicePlatform) => {
        if (isPerf(cc, 'budget')) {
          const m = strOf(cc.arguments[0]);
          if (m) (c!.budgets.get(m) ?? c!.budgets.set(m, []).get(m)!).push({ call: cc, scope, index, ...(tag ? { tag } : {}) });
        } else if (isPerf(cc, 'device') && !tag) c!.devices.push({ call: cc, scope, index });
      };
      add(call);
      if (isPerf(call, 'platform')) {
        const body = callback(call);
        const p = strOf(call.arguments[0]);
        if (body && (p === 'ios' || p === 'android')) for (const s of body.statements) if (ts.isExpressionStatement(s) && ts.isCallExpression(s.expression)) add(s.expression, p);
      }
    });
    cfgCache.set(scope, c);
    return c;
  };

  const objProp = (o: TS.ObjectLiteralExpression, name: string) => o.properties.find((p): p is TS.PropertyAssignment => ts.isPropertyAssignment(p) && (ts.isIdentifier(p.name) || ts.isStringLiteralLike(p.name)) && p.name.text === name);
  type Kind = 'plain' | 'keyed' | 'opaque';
  const kindOf = (c: Cfg): Kind => {
    const v = c.call.arguments[1];
    if (!v || !ts.isObjectLiteralExpression(v)) return 'opaque';
    return objProp(v, 'ios') || objProp(v, 'android') ? 'keyed' : 'plain';
  };
  /** The call that decides `metric` on the platform for a test: per scope the platform-specific call wins over a plain one; the innermost scope wins. */
  const budgetSource = (chain: Chain, metric: MetricKey): Cfg | undefined => {
    for (const { scope, index } of chain) {
      const here = (configOf(scope).budgets.get(metric) ?? []).filter((c) => c.index < index);
      const specific = here.filter((c) => (c.tag ? c.tag === plan.platform : kindOf(c) === 'keyed' && objProp(c.call.arguments[1] as TS.ObjectLiteralExpression, plan.platform)));
      const pick = specific[specific.length - 1] ?? here.filter((c) => !c.tag && kindOf(c) !== 'keyed' || (c.tag === plan.platform)).pop();
      if (pick) return pick;
      // only the other platform is budgeted in this scope: the new numbers join that call
      const keyed = here.filter((c) => !c.tag && kindOf(c) === 'keyed');
      if (keyed.length) return keyed[keyed.length - 1];
    }
    return undefined;
  };
  const deviceSource = (chain: Chain): Cfg | undefined => {
    for (const { scope, index } of chain) {
      const hit = configOf(scope).devices.filter((c) => c.index < index && c.call.arguments[0] && ts.isObjectLiteralExpression(c.call.arguments[0]) && objProp(c.call.arguments[0], plan.platform)).pop();
      if (hit) return hit;
    }
    return undefined;
  };

  const edits: Edit[] = [];
  const changes: string[] = [];
  const inserts = new Map<number, { scope: Scope; budgets: [MetricKey, Limits][]; device?: ReferenceSpec }>();
  const sameLimits = (a: Limits, b: Limits) => a.p50 === b.p50 && a.p95 === b.p95;
  const titleList = (ts_: SourceTest[]) => ts_.map((t) => `'${t.title}'`).join(', ');
  const under = (chain: Chain, scope: Scope) => chain.some((c) => c.scope === scope);

  // A scoped call reaches every test under it that nothing nearer overrides: the group of tests one write affects.
  type Target = { id: string; existing?: Cfg; into?: Scope };
  const budgetTarget = (l: Located, metric: MetricKey): Target => {
    const src = budgetSource(l.chain, metric);
    return src ? { id: `edit:${src.call.getStart(sf)}`, existing: src } : { id: `new:${metric}:${scopeIdOf(l.chain[0].scope)}`, into: l.chain[0].scope };
  };
  const scopeIds = new Map<Scope, number>();
  const scopeIdOf = (s: Scope) => scopeIds.get(s) ?? (scopeIds.set(s, scopeIds.size), scopeIds.size - 1);
  /** Tests (of the whole file) that a write to `t` for `metric` reaches. */
  const reached = (t: Target, metric: MetricKey): Located[] =>
    allLocated.filter((l) => {
      const mine = budgetTarget(l, metric);
      if (mine.id === t.id) return true;
      // a new call in scope S also reaches deeper tests that have no budget of their own for the metric
      return !!t.into && mine.into !== undefined && under(l.chain, t.into);
    });

  const edited = new Set<string>();
  const outermost = new Map<string, Scope>(); // per captured test: the outermost scope a budget write lands in
  for (const { cap, loc } of capLocated) {
    for (const metric of METRIC_KEYS) {
      const lim = cap.limits[metric];
      if (!lim) continue;
      const target = budgetTarget(loc, metric);
      const scope = target.existing?.scope ?? target.into!;
      const prev = outermost.get(key(cap));
      if (!prev || depth(scope) < depth(prev)) outermost.set(key(cap), scope);
      if (edited.has(target.id)) continue;
      // every test this write reaches must be in the capture and have measured the same numbers
      const group = reached(target, metric);
      const bad: string[] = [];
      const notCaptured = group.filter((g) => !capLocated.some((c) => c.loc === g || key(c.cap) === key(g.test)));
      if (notCaptured.length) bad.push(`also applies to ${titleList(notCaptured.map((g) => g.test))}, which this capture did not measure`);
      const diff = group.filter((g) => {
        const c = capLocated.find((x) => key(x.cap) === key(g.test));
        return c && (!c.cap.limits[metric] || !sameLimits(c.cap.limits[metric]!, lim));
      });
      if (diff.length) bad.push(`also applies to ${titleList(diff.map((g) => g.test))}, which measured different ${metric} numbers (${[...new Set(group.map((g) => capLocated.find((x) => key(x.cap) === key(g.test))?.cap.limits[metric]).filter(Boolean).map((l) => `p50 ${l!.p50} / p95 ${l!.p95}`))].join(' vs ')})`);
      if (bad.length) {
        const where = target.existing ? `perf.budget('${metric}') at line ${lineOf(target.existing.call)} (in ${scope.label})` : `a new perf.budget('${metric}') in ${scope.label}`;
        problems.push(`${cap.title}: ${where} ${bad.join('; ')}. A scoped budget applies to every test under it. Nothing was written. Capture exactly these tests together with equal numbers, or give each test its own perf.describe(...) so a budget reaches only that test.`);
        continue;
      }
      edited.add(target.id);
      if (target.existing) editBudget(target.existing, metric, lim, edits, problems, changes);
      else {
        const at = insertionPoint(scope);
        if (at === undefined) problems.push(`${cap.title}: no place to add perf.budget('${metric}') in ${scope.label}`);
        else {
          const e = inserts.get(at) ?? inserts.set(at, { scope, budgets: [] }).get(at)!;
          e.budgets.push([metric, lim]);
          changes.push(`perf.budget('${metric}', { ${plan.platform}: ${limitsText(lim)} }) added in ${scope.label}`);
        }
      }
    }
  }

  // ---- perf.device, with the budgets
  const doneDevice = new Set<string>();
  for (const { cap, loc } of capLocated) {
    if (!cap.reference || !Object.keys(cap.limits).length) continue;
    const src = deviceSource(loc.chain);
    const scope = src?.scope ?? outermost.get(key(cap)) ?? loc.chain[0].scope;
    const id = src ? `edit:${src.call.getStart(sf)}` : `new:${scopeIdOf(scope)}`;
    if (doneDevice.has(id)) continue;
    const group = allLocated.filter((l) => {
      const s = deviceSource(l.chain);
      return src ? s?.call === src.call : !s && under(l.chain, scope);
    });
    const unmeasured = group.filter((g) => {
      const c = capLocated.find((x) => key(x.cap) === key(g.test));
      return !c || !c.cap.reference || !Object.keys(c.cap.limits).length;
    });
    if (unmeasured.length) {
      problems.push(`${cap.title}: perf.device in ${scope.label}${src ? ` (line ${lineOf(src.call)})` : ''} also applies to ${titleList(unmeasured.map((g) => g.test))}, which this capture did not write budgets for. Budgets and the reference device are written together, so nothing was written. Capture them together, or give each test its own perf.describe(...).`);
      continue;
    }
    const names = [...new Set(group.map((g) => JSON.stringify(capLocated.find((x) => key(x.cap) === key(g.test))!.cap.reference)))];
    if (names.length > 1) {
      problems.push(`${cap.title}: perf.device in ${scope.label} reaches several tests that need different reference devices`);
      continue;
    }
    doneDevice.add(id);
    if (src) editDevice(src, cap.reference, edits, problems, changes);
    else {
      const at = insertionPoint(scope);
      if (at === undefined) problems.push(`${cap.title}: no place to add perf.device in ${scope.label}`);
      else {
        const e = inserts.get(at) ?? inserts.set(at, { scope, budgets: [] }).get(at)!;
        e.device = cap.reference;
        changes.push(`perf.device({ ${plan.platform}: ${referenceText(cap.reference)} }) added in ${scope.label}`);
      }
    }
  }
  if (problems.length) return { problems };

  // ---- insertions
  for (const [at, ins] of inserts) {
    const stmt = ins.scope.statements.find((s) => s.getFullStart() <= at && at <= s.getStart(sf));
    const indent = stmt ? source.slice(lineStart(stmt.getStart(sf)), stmt.getStart(sf)).match(/^[ \t]*/)![0] : '';
    const lines = [`// ${plan.comment}`, ...ins.budgets.sort((a, b) => METRIC_KEYS.indexOf(a[0]) - METRIC_KEYS.indexOf(b[0])).map(([m, l]) => `perf.budget(${q(m)}, { ${plan.platform}: ${limitsText(l)} });`), ...(ins.device ? [`perf.device({ ${plan.platform}: ${referenceText(ins.device)} });`] : [])];
    edits.push({ start: at, end: at, text: lines.map((l) => `${indent}${l}\n`).join('') + '\n' });
  }

  // ---- apply
  const sorted = [...edits].sort((a, b) => b.start - a.start || b.end - a.end);
  for (let i = 1; i < sorted.length; i++) if (sorted[i].end > sorted[i - 1].start) return { problems: ['internal: overlapping edits; nothing was written'] };
  let text = source;
  for (const e of sorted) text = text.slice(0, e.start) + e.text + text.slice(e.end);
  const syntax = ts.transpileModule(text, { reportDiagnostics: true, fileName: 'x.ts', compilerOptions: { target: ts.ScriptTarget.ESNext } }).diagnostics ?? [];
  if (syntax.length) return { problems: [`internal: the edit would leave a syntax error (${ts.flattenDiagnosticMessageText(syntax[0].messageText, '\n')}); nothing was written`] };
  return { text, changes };

  // ---- helpers that need the closure
  function depth(s: Scope): number {
    let n = 0;
    for (let p = s.parent; p; p = p.parent) n++;
    return n;
  }
  function lineStart(pos: number): number {
    return source.lastIndexOf('\n', pos - 1) + 1;
  }
  /** Where new config calls of a scope go: the line where the first test or describe of that scope starts (above the comments that belong to it). */
  function insertionPoint(scope: Scope): number | undefined {
    const first = scope.statements.find((s) => {
      let hit = false;
      const walk = (n: TS.Node) => {
        if (isPerf(n) || isPerf(n, 'describe')) hit = true;
        if (!hit) ts.forEachChild(n, walk);
      };
      walk(s);
      return hit;
    });
    if (!first) return undefined;
    const lead = ts.getLeadingCommentRanges(source, first.getFullStart());
    return lineStart(lead?.length ? lead[0].pos : first.getStart(sf));
  }
  function editBudget(c: Cfg, metric: MetricKey, lim: Limits, out: Edit[], probs: string[], notes: string[]) {
    const arg = c.call.arguments[1];
    const where = `perf.budget('${metric}') at line ${lineOf(c.call)}`;
    if (!arg || !ts.isObjectLiteralExpression(arg)) return void probs.push(`${where}: its limits are not an object literal, so it cannot be edited safely; write the numbers there by hand or inline them`);
    const kind = kindOf(c);
    if (kind === 'plain' && c.tag === plan.platform) {
      if (setLimits(arg, lim, out, probs, where)) notes.push(`${where}: p50/p95 updated (${plan.platform})`);
    } else if (kind === 'plain') {
      // platform-independent: this platform gets the new numbers, the other keeps the old ones
      const old = source.slice(arg.getStart(sf), arg.end);
      const merged = mergeBudgetValue(literalValue(arg), plan.platform, lim) as Record<string, Limits>;
      out.push({ start: arg.getStart(sf), end: arg.end, text: `{ ${plan.platform}: ${limitsText(merged[plan.platform])}, ${other(plan.platform)}: ${old} }` });
      notes.push(`${where}: platform-independent limits became { ${plan.platform}: new, ${other(plan.platform)}: old } so ${other(plan.platform)} keeps its numbers`);
    } else {
      const mine = objProp(arg, plan.platform);
      if (mine) {
        const v = mine.initializer;
        if (ts.isObjectLiteralExpression(v)) {
          if (setLimits(v, lim, out, probs, where)) notes.push(`${where}: ${plan.platform} p50/p95 updated`);
        } else probs.push(`${where}: its ${plan.platform} limits are not an object literal, so it cannot be edited safely`);
      } else {
        const first = arg.properties[0];
        if (first) out.push({ start: first.getStart(sf), end: first.getStart(sf), text: `${plan.platform}: ${limitsText(lim)}, ` });
        else out.push({ start: arg.getStart(sf), end: arg.end, text: `{ ${plan.platform}: ${limitsText(lim)} }` });
        notes.push(`${where}: ${plan.platform} limits added, ${other(plan.platform)} untouched`);
      }
    }
  }
  function editDevice(c: Cfg, ref: ReferenceSpec, out: Edit[], probs: string[], notes: string[]) {
    const arg = c.call.arguments[0] as TS.ObjectLiteralExpression;
    const mine = objProp(arg, plan.platform)!;
    const next = referenceText(ref);
    const v = mine.initializer;
    if (source.slice(v.getStart(sf), v.end) === next) return;
    out.push({ start: v.getStart(sf), end: v.end, text: next });
    notes.push(`perf.device at line ${lineOf(c.call)}: ${plan.platform} reference is now ${ref.name} (${ref.kind})`);
  }
  function setLimits(o: TS.ObjectLiteralExpression, lim: Limits, out: Edit[], probs: string[], where: string): boolean {
    if (!o.properties.length) {
      out.push({ start: o.getStart(sf), end: o.end, text: limitsText(lim) });
      return true;
    }
    let changed = false;
    for (const k of ['p50', 'p95'] as const) {
      const p = objProp(o, k);
      if (!p) {
        const last = o.properties[o.properties.length - 1];
        out.push({ start: last.end, end: last.end, text: `, ${k}: ${lim[k]}` });
        changed = true;
      } else if (ts.isNumericLiteral(p.initializer) || (ts.isPrefixUnaryExpression(p.initializer) && ts.isNumericLiteral(p.initializer.operand))) {
        const cur = source.slice(p.initializer.getStart(sf), p.initializer.end);
        if (Number(cur) !== lim[k]) {
          out.push({ start: p.initializer.getStart(sf), end: p.initializer.end, text: String(lim[k]) });
          changed = true;
        }
      } else probs.push(`${where}: ${k} is not a number literal, so it cannot be edited safely`);
    }
    return changed;
  }
  function literalValue(o: TS.ObjectLiteralExpression): BudgetValue {
    const v: Record<string, number> = {};
    for (const k of ['p50', 'p95']) {
      const p = objProp(o, k);
      if (p && ts.isNumericLiteral(p.initializer)) v[k] = Number(p.initializer.text);
    }
    return v;
  }
}

/** A readable line diff (changed lines with one line of context) of two texts that differ in a few places. */
export function renderDiff(before: string, after: string, label: string): string {
  const a = before.split('\n');
  const b = after.split('\n');
  const n = a.length;
  const m = b.length;
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  const ops: { t: ' ' | '-' | '+'; s: string; ai: number }[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) ops.push({ t: ' ', s: a[i++], ai: i }), j++;
    else if (i < n && (j === m || lcs[i + 1][j] >= lcs[i][j + 1])) ops.push({ t: '-', s: a[i++], ai: i });
    else ops.push({ t: '+', s: b[j++], ai: i + 1 });
  }
  const keep = ops.map((o, k) => o.t !== ' ' || ops.slice(Math.max(0, k - 1), k + 2).some((x) => x.t !== ' '));
  const out = [`--- ${label}`, `+++ ${label}`];
  let gap = false;
  ops.forEach((o, k) => {
    if (!keep[k]) return void (gap = true);
    if (gap) out.push('  …');
    gap = false;
    out.push(`${o.t === ' ' ? ' ' : o.t} ${o.s}`.replace(/\s+$/, ''));
  });
  return out.join('\n');
}
