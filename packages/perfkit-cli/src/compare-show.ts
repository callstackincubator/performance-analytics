/**
 * `perfkit-cli compare show [path] [--format text|md|html]`: re-renders a saved compare.json without building or touching a device.
 * `text` is the table `compare` printed (the same renderer), `md` is for pasting into a chat or a pull request comment, `html` is the report page.
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { CompareSummary } from './compare.ts';
import { renderCompareHtml } from './compare-html.ts';
import { renderMarkdown } from './compare-md.ts';
import { painter, renderResult } from './compare-ui.ts';
import { reportDir } from './report.ts';

export const SHOW_FORMATS = ['text', 'md', 'html'] as const;
export type ShowFormat = (typeof SHOW_FORMATS)[number];
export type ShowArgs = { path?: string; format: ShowFormat };

export const SHOW_USAGE = `usage: perfkit-cli compare show [path] [--format text|md|html]
  Re-renders a saved compare.json: no build, no device. The exit code is the saved verdict's (0 no regression, 1 regression); 2 when there is nothing to show.
  path                  a compare.json, or the directory holding it (default: the latest under performance/reports/compare/)
  --format text|md|html  text = the terminal table compare printed (default); md = Markdown for a chat or a pull request comment; html = rewrites the self-contained index.html next to compare.json and prints its path`;

/** Parses `compare show` arguments; returns an error message string on bad input. */
export function parseShowArgs(argv: string[]): ShowArgs | string {
  const out: ShowArgs = { format: 'text' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--format' || a.startsWith('--format=')) {
      const v = a.includes('=') ? a.slice(a.indexOf('=') + 1) : argv[++i];
      if (!(SHOW_FORMATS as readonly string[]).includes(v ?? '')) return `--format needs one of ${SHOW_FORMATS.join(', ')}`;
      out.format = v as ShowFormat;
    } else if (a.startsWith('--')) return `unknown option ${a}`;
    else if (out.path === undefined) out.path = a;
    else return `unexpected argument ${a}`;
  }
  return out;
}

/** The compare.json to show: `path` (the file, or a directory holding it), else the latest run under the compare reports directory. Throws with the reason. */
export function findCompareJson(root: string, path?: string): string {
  if (path) {
    const p = resolve(root, path);
    if (!existsSync(p)) throw new Error(`${p} does not exist`);
    const file = statSync(p).isDirectory() ? join(p, 'compare.json') : p;
    if (!existsSync(file)) throw new Error(`no compare.json in ${p}`);
    return file;
  }
  const dir = join(reportDir(root), 'compare');
  const runs = existsSync(dir) ? readdirSync(dir).filter((d) => existsSync(join(dir, d, 'compare.json'))).sort() : [];
  if (!runs.length) throw new Error(`no saved compare under ${dir}: run \`perfkit-cli compare\` first, or pass a path`);
  return join(dir, runs[runs.length - 1], 'compare.json');
}

export function readSummary(file: string): CompareSummary {
  let s: CompareSummary;
  try {
    s = JSON.parse(readFileSync(file, 'utf8')) as CompareSummary;
  } catch (e) {
    throw new Error(`${file} is not readable JSON: ${(e as Error).message}`);
  }
  if (s?.schema !== 1 || !Array.isArray(s.measures)) throw new Error(`${file} is not a compare summary (schema 1)`);
  return s;
}

/** The text of `compare show`: terminal text identical to what `compare` printed, or Markdown. `color` follows the stream. */
export function renderSaved(s: CompareSummary, file: string, format: ShowFormat, color = false): string {
  if (format === 'html') return renderCompareHtml(s);
  return format === 'md' ? renderMarkdown(s) : renderResult(s, s.iterations, file, painter(color)).join('\n');
}

/** Writes the HTML report next to `file` (links to the launch reports are relative to it) and returns its path. */
export function writeHtmlReport(s: CompareSummary, file: string): string {
  const out = join(dirname(file), 'index.html');
  writeFileSync(out, renderCompareHtml(s));
  return out;
}
