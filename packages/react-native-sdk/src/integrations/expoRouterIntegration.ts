import { navigationSession } from '../screenNavigation';

const PREFETCH_MEASURE_NAME = 'app.navigation.prefetch';
const MISSING_PERFORMANCE_API_ERROR =
  'Expo Router integration requires the Web Performance API (React Native 0.84+)';
const PREFETCH_WRAPPED_MARKER = '__margeloPrefetchWrapped';
const UNKNOWN_ROUTE_NAME = 'unknown';

export type ExpoRouterHref =
  | string
  | {
      pathname: string;
      params?: Record<string, any>;
    };

export interface ExpoRouter {
  prefetch?(href: ExpoRouterHref): unknown;
  push?(...args: unknown[]): unknown;
  replace?(...args: unknown[]): unknown;
  back?(): unknown;
  navigate?(...args: unknown[]): unknown;
}

export type ExpoRouterSanitizeContext = {
  href: ExpoRouterHref;
  routeName: string;
  durationMs: number;
};

export type ExpoRouterLogger = (
  message: string,
  context?: Record<string, unknown>
) => void;

export type ExpoRouterIntegrationOptions = {
  sanitizeDetail?: (
    context: ExpoRouterSanitizeContext
  ) => Record<string, unknown> | undefined;
  logger?: ExpoRouterLogger;
};

type PerformanceMeasureOptions = {
  start?: number;
  end?: number;
  detail?: Record<string, unknown>;
};

type PerformanceApi = {
  now: () => number;
  measure: (
    measureName: string,
    startOrMeasureOptions?: string | PerformanceMeasureOptions,
    endMark?: string
  ) => unknown;
};

type WrappedExpoRouter = ExpoRouter & {
  [PREFETCH_WRAPPED_MARKER]?: boolean;
};

function getPerformanceApi(): PerformanceApi | null {
  const globalWithPerformance = globalThis as { performance?: unknown };
  const performanceCandidate = globalWithPerformance.performance;

  if (
    typeof performanceCandidate !== 'object' ||
    performanceCandidate === null
  ) {
    return null;
  }

  const maybePerformance = performanceCandidate as Partial<PerformanceApi>;
  if (
    typeof maybePerformance.now !== 'function' ||
    typeof maybePerformance.measure !== 'function'
  ) {
    return null;
  }

  return maybePerformance as PerformanceApi;
}

function isPromiseLike(value: unknown): value is Promise<unknown> {
  if (
    (typeof value !== 'object' && typeof value !== 'function') ||
    value === null
  ) {
    return false;
  }

  return typeof (value as Promise<unknown>).then === 'function';
}

function deriveRouteName(href: ExpoRouterHref): string {
  if (typeof href === 'string') {
    return href;
  }

  if (
    typeof href === 'object' &&
    href !== null &&
    typeof href.pathname === 'string' &&
    href.pathname.length > 0
  ) {
    return href.pathname;
  }

  return UNKNOWN_ROUTE_NAME;
}

function buildDetail(
  href: ExpoRouterHref,
  routeName: string,
  durationMs: number,
  sanitizeDetail: ExpoRouterIntegrationOptions['sanitizeDetail'] | undefined,
  log: ExpoRouterLogger
): Record<string, unknown> {
  const detail: Record<string, unknown> = {
    route: { name: routeName },
    is_prefetch: true,
  };

  if (typeof sanitizeDetail !== 'function') {
    return detail;
  }

  try {
    const sanitizedDetail = sanitizeDetail({
      href,
      routeName,
      durationMs,
    });

    if (typeof sanitizedDetail === 'object' && sanitizedDetail !== null) {
      Object.assign(detail, sanitizedDetail);
    }
  } catch (error) {
    // Sanitizer errors must not alter app behavior.
    log('sanitizeDetail threw an error, continuing with base detail', {
      routeName,
      error: String(error),
    });
  }

  return detail;
}

export function wrapExpoRouter<T extends ExpoRouter>(
  router: T,
  options?: ExpoRouterIntegrationOptions
): T;
export function wrapExpoRouter<T extends ExpoRouter | null | undefined>(
  router: T,
  options?: ExpoRouterIntegrationOptions
): T;
export function wrapExpoRouter<T extends ExpoRouter | null | undefined>(
  router: T,
  options: ExpoRouterIntegrationOptions = {}
): T {
  const logger = options.logger;
  const log: ExpoRouterLogger = (message, context) => {
    if (typeof logger !== 'function') {
      return;
    }

    try {
      logger(message, context);
    } catch {
      // Logging is best-effort and must never change app behavior.
    }
  };

  if (router == null || typeof router !== 'object') {
    return router;
  }

  if (typeof router.prefetch !== 'function') {
    return router;
  }

  const wrappedRouter = router as WrappedExpoRouter;
  if (wrappedRouter[PREFETCH_WRAPPED_MARKER]) {
    log('Expo Router prefetch is already wrapped');
    return router;
  }

  const performanceApi = getPerformanceApi();
  if (performanceApi === null) {
    log(MISSING_PERFORMANCE_API_ERROR);
    throw new Error(MISSING_PERFORMANCE_API_ERROR);
  }

  const originalPrefetch = router.prefetch.bind(router);
  const sanitizeDetail = options.sanitizeDetail;

  log('Wrapping Expo Router prefetch');

  wrappedRouter.prefetch = ((href: ExpoRouterHref): unknown => {
    const session = navigationSession;
    if (!session) return originalPrefetch(href);
    const routeName = deriveRouteName(href);
    const start = performanceApi.now();

    log('Prefetch started', {
      routeName,
    });

    const emitMeasure = (): void => {
      if (session !== navigationSession) return;
      const end = performanceApi.now();
      const durationMs = end - start;
      const detail = buildDetail(
        href,
        routeName,
        durationMs,
        sanitizeDetail,
        log
      );

      performanceApi.measure(PREFETCH_MEASURE_NAME, {
        start,
        end,
        detail,
      });

      log('Prefetch measured', {
        routeName,
        durationMs,
        detail,
      });
    };

    try {
      const result = originalPrefetch(href);

      if (isPromiseLike(result)) {
        return result
          .then((value) => {
            emitMeasure();
            return value;
          })
          .catch((error) => {
            log('Prefetch failed', {
              routeName,
              error: String(error),
            });
            throw error;
          });
      }

      emitMeasure();
      return result;
    } catch (error) {
      log('Prefetch failed', {
        routeName,
        error: String(error),
      });
      throw error;
    }
  }) as NonNullable<ExpoRouter['prefetch']>;

  wrappedRouter[PREFETCH_WRAPPED_MARKER] = true;

  return router;
}
