import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Reporter } from 'e2e';
import { setDefaultEnvironment, type EnvironmentConfig } from './environment.ts';
import { REPORT_DIR, latestPerTitle, type PerfReport } from './report.ts';
import { renderCliSummary, renderCompareWarnings, supportsColor } from './summary.ts';

/**
 * e2e reporter: after the run (and e2e's own summary) prints one short summary per perf test and a link to
 * performance/reports/index.html. Runs in the main process, so it reads the JSON files the workers wrote.
 * `environment` is the project-level default for perf.environment() (a suite's own call overrides it key by key).
 * Construction only records that default (workers build their own copy).
 */
export function perfReporter(opts: { environment?: EnvironmentConfig } = {}): Reporter {
  // e2e loads the config in every worker, so this is how perf() there sees the project-level defaults.
  setDefaultEnvironment(opts.environment);
  const started = Date.now();
  return {
    name: 'perf',
    async onRunFinished(run) {
      const dir = join(run.projectRoot, REPORT_DIR);
      let reports: PerfReport[] = [];
      try {
        reports = latestPerTitle(
          readdirSync(dir)
            .filter((f) => f.endsWith('.json'))
            .map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')) as PerfReport)
            .filter((r) => Date.parse(r.startedAt) >= started - 5000),
        );
      } catch {}
      if (!reports.length) return;
      // e2e strips control characters from reporter rows (no colour, no OSC 8 links), so print directly.
      const on = supportsColor();
      const c = (code: string, t: string) => (on ? `\x1b[${code}m${t}\x1b[0m` : t);
      const url = pathToFileURL(join(dir, 'index.html')).href;
      // OSC 8 hyperlink: terminals open it with the system handler (browser) instead of the editor.
      const link = on ? `\x1b]8;;${url}\x1b\\${c('4;36', url)}\x1b]8;;\x1b\\` : url;
      const label = (t: string) => c('2', t.padStart(11) + '  ');
      process.stdout.write(
        '\n' +
          label('Perf') + c('1', 'Results') + '\n\n' +
          reports.map((r) => renderCliSummary(r, { color: on })).join('\n\n') +
          '\n\n' +
          (renderCompareWarnings(reports, { color: on }) ? renderCompareWarnings(reports, { color: on }) + '\n\n' : '') +
          label('Perf report') + link + '\n\n',
      );
      return [];
    },
  };
}
