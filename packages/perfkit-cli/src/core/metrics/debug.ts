/** `PERF_DEBUG_ATTACH=1`: timestamped attach/detach lifecycle lines on stderr. Off by default. */
export function debugAttach(event: string, detail?: unknown): void {
  if (!process.env.PERF_DEBUG_ATTACH) return;
  const text = detail === undefined ? '' : ` ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`;
  process.stderr.write(`[attach ${new Date().toISOString()}] ${event}${text}\n`);
}
