import MargeloAnalyticsSdk from './NativeMargeloAnalyticsSdk';
import { installAutoLifecycleKeyboardTracking } from './internals/installAutoLifecycleKeyboardTracking';
import type { AnalyticsConfig, DebugStoredPayloadFiles } from './types';

const DEFAULT_SAMPLE_INTERVAL_MS = 10_000;
const DEFAULT_ENABLE_BACKGROUND_SAMPLING = false;

export const PerformanceAnalytics = {
  init(config: AnalyticsConfig): void {
    const sampleIntervalMs =
      config.sampleIntervalMs ?? DEFAULT_SAMPLE_INTERVAL_MS;
    const enableBackgroundSampling =
      config.enableBackgroundSampling ?? DEFAULT_ENABLE_BACKGROUND_SAMPLING;
    const autoInjectTTI = config.autoInjectTTI ?? true;
    const enableTouchTracking = config.enableTouchTracking ?? true;

    MargeloAnalyticsSdk.setup(
      config.apiToken,
      sampleIntervalMs,
      enableBackgroundSampling,
      autoInjectTTI,
      enableTouchTracking
    );
    installAutoLifecycleKeyboardTracking();
  },

  flushNow(): void {
    MargeloAnalyticsSdk.flushNow();
  },

  readStoredPayloadFilesForDebug(): Promise<DebugStoredPayloadFiles> {
    return MargeloAnalyticsSdk.readStoredPayloadFilesForDebug();
  },
};

export type {
  AnalyticsConfig,
  DebugPayloadFile,
  DebugStoredPayloadFiles,
} from './types';
export { reactNavigationIntegration } from './integrations/reactNavigationIntegration';
export type {
  ReactNavigationIntegration,
  ReactNavigationIntegrationOptions,
  ReactNavigationLogger,
} from './integrations/reactNavigationIntegration';
export { wrapExpoRouter } from './integrations/expoRouterIntegration';
export type {
  ExpoRouter,
  ExpoRouterHref,
  ExpoRouterIntegrationOptions,
  ExpoRouterLogger,
  ExpoRouterSanitizeContext,
} from './integrations/expoRouterIntegration';
export { TTIMeasurementView } from './TTIMeasurementView';
export type {
  TTIMeasurementViewProps,
  TTIMeasuredEvent,
} from './TTIMeasurementView';

export default PerformanceAnalytics;
