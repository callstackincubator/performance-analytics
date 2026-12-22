import MargeloAnalyticsSdk from '../NativeMargeloAnalyticsSdk';

let installed = false;

/**
 * Lab mode only. Streams the app's `performance.mark` / `performance.measure` entries to the lab host (callstack regression) as events on
 * the device clock, so a test can name the measure that ends a screen (`perf.display({ full: 'posts.lcp' })`). Entry times are
 * performance.now() values, which are the same monotonic clock the native lab samples use. Entries are delivered in batches and
 * carry their own timestamps, so delivery latency does not matter. A no-op in every build that is not a lab build with a lab host.
 */
export function installLabEvents(): void {
  if (installed) return;
  if (!MargeloAnalyticsSdk.isLabEnabled()) return;
  installed = true;
  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      MargeloAnalyticsSdk.labEvent(
        entry.name,
        entry.entryType,
        entry.startTime,
        entry.duration
      );
    }
  });
  observer.observe({ type: 'mark', buffered: true });
  observer.observe({ type: 'measure', buffered: true });
}
