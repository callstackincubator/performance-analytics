import MargeloAnalyticsSdk from '../NativeMargeloAnalyticsSdk';

type AppStartType = 'cold' | 'warm';

let appStartType: AppStartType | undefined;

function markOnce(name: string, startTime: number): void {
  const existing = performance.getEntriesByName(name, 'mark');
  if (existing.length === 0) performance.mark(name, { startTime });
}

/** Registers native timestamps as soon as the first visible launch is known. */
export function getAppStartType(): AppStartType | undefined {
  if (appStartType !== undefined) return appStartType;

  const { processStart, launchStart, startType } =
    MargeloAnalyticsSdk.getStartupMarks();
  if (processStart !== undefined) markOnce('app.processStart', processStart);
  if (launchStart !== undefined && startType !== undefined) {
    markOnce('app.launchStart', launchStart);
    appStartType = startType;
  }
  return appStartType;
}
