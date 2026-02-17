import type { NavigationContainerRef, NavigationRoute } from './types';

const ROUTE_CHANGE_MEASURE_NAME = 'margelo.navigation.route-change';
const MISSING_PERFORMANCE_API_ERROR =
  'React Navigation integration requires the Web Performance API (React Native 0.84+)';
const INVALID_NAVIGATION_CONTAINER_ERROR =
  'registerNavigationContainer expected a NavigationContainer ref or React ref object';

type RouteIdentity = {
  name: string;
  key: string;
};

type RouteChangeDetail = {
  route: RouteIdentity;
  previous_route?: RouteIdentity;
  is_initial: boolean;
};

type PerformanceMeasureOptions = {
  start?: number;
  detail?: RouteChangeDetail;
};

type PerformanceApi = {
  now: () => number;
  measure: (
    measureName: string,
    startOrMeasureOptions?: string | PerformanceMeasureOptions,
    endMark?: string
  ) => unknown;
};

type ReactRefObject = {
  current: NavigationContainerRef | null | undefined;
};

type RegisterNavigationContainerInput =
  | NavigationContainerRef
  | ReactRefObject
  | null
  | undefined;

export type ReactNavigationLogger = (
  message: string,
  context?: Record<string, unknown>
) => void;

export type ReactNavigationIntegrationOptions = {
  trackInitialRoute?: boolean;
  logger?: ReactNavigationLogger;
};

export type ReactNavigationIntegration = {
  registerNavigationContainer: (ref: RegisterNavigationContainerInput) => void;
};

function isNavigationContainerRef(
  value: unknown
): value is NavigationContainerRef {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const maybeRef = value as Partial<NavigationContainerRef>;
  return (
    typeof maybeRef.addListener === 'function' &&
    typeof maybeRef.getCurrentRoute === 'function' &&
    typeof maybeRef.getState === 'function'
  );
}

function resolveNavigationContainer(
  value: RegisterNavigationContainerInput
): NavigationContainerRef | null {
  if (isNavigationContainerRef(value)) {
    return value;
  }

  if (typeof value === 'object' && value !== null && 'current' in value) {
    const maybeRef = (value as ReactRefObject).current;
    if (isNavigationContainerRef(maybeRef)) {
      return maybeRef;
    }
  }

  return null;
}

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

function getCurrentRoute(
  navigationContainer: NavigationContainerRef
): NavigationRoute | null {
  const currentRoute = navigationContainer.getCurrentRoute();
  if (currentRoute) {
    return currentRoute;
  }

  const state = navigationContainer.getState();
  const routes = state?.routes;
  if (!Array.isArray(routes) || routes.length === 0) {
    return null;
  }

  const currentIndex =
    typeof state?.index === 'number' ? state.index : routes.length - 1;
  const safeIndex = Math.min(Math.max(currentIndex, 0), routes.length - 1);
  return routes[safeIndex] ?? null;
}

function toRouteIdentity(route: NavigationRoute | null): RouteIdentity | null {
  if (!route) {
    return null;
  }

  if (typeof route.name !== 'string' || route.name.length === 0) {
    return null;
  }

  const routeKey =
    typeof route.key === 'string' && route.key.length > 0
      ? route.key
      : route.name;

  return {
    name: route.name,
    key: routeKey,
  };
}

export function reactNavigationIntegration(
  options: ReactNavigationIntegrationOptions = {}
): ReactNavigationIntegration {
  const trackInitialRoute = options.trackInitialRoute ?? true;
  const logger = options.logger;
  const log: ReactNavigationLogger = (message, context) => {
    if (typeof logger !== 'function') {
      return;
    }

    try {
      logger(message, context);
    } catch {
      // Logging is best-effort and must never change app behavior.
    }
  };

  let removeStateListener: (() => void) | null = null;
  let registeredContainer: NavigationContainerRef | null = null;
  let previousRoute: RouteIdentity | null = null;
  let hasTrackedRoute = false;

  return {
    registerNavigationContainer(ref: RegisterNavigationContainerInput): void {
      const performanceApi = getPerformanceApi();
      if (performanceApi === null) {
        log(MISSING_PERFORMANCE_API_ERROR);
        throw new Error(MISSING_PERFORMANCE_API_ERROR);
      }

      const navigationContainer = resolveNavigationContainer(ref);
      if (navigationContainer === null) {
        log(INVALID_NAVIGATION_CONTAINER_ERROR);
        throw new Error(INVALID_NAVIGATION_CONTAINER_ERROR);
      }

      if (
        registeredContainer === navigationContainer &&
        removeStateListener !== null
      ) {
        log('Navigation container already registered');
        return;
      }

      if (removeStateListener !== null) {
        removeStateListener();
      }

      registeredContainer = navigationContainer;
      removeStateListener = null;
      previousRoute = null;
      hasTrackedRoute = false;

      log('Registered navigation container');

      const trackRouteChange = (): void => {
        const currentRoute = toRouteIdentity(
          getCurrentRoute(navigationContainer)
        );
        if (currentRoute === null) {
          log('No current route available');
          return;
        }

        if (previousRoute !== null && previousRoute.key === currentRoute.key) {
          log('Route key unchanged, skipping measurement', {
            routeName: currentRoute.name,
            routeKey: currentRoute.key,
          });
          return;
        }

        const isInitialRoute = !hasTrackedRoute;
        if (isInitialRoute && !trackInitialRoute) {
          previousRoute = currentRoute;
          hasTrackedRoute = true;
          log('Skipping initial route due to trackInitialRoute=false', {
            routeName: currentRoute.name,
            routeKey: currentRoute.key,
          });
          return;
        }

        const detail: RouteChangeDetail = {
          route: currentRoute,
          is_initial: isInitialRoute,
        };

        if (previousRoute !== null) {
          detail.previous_route = previousRoute;
        }

        performanceApi.measure(ROUTE_CHANGE_MEASURE_NAME, {
          start: performanceApi.now(),
          detail,
        });

        log('Route change measured', {
          routeName: currentRoute.name,
          routeKey: currentRoute.key,
          isInitialRoute,
          previousRouteName: previousRoute?.name,
          previousRouteKey: previousRoute?.key,
        });

        previousRoute = currentRoute;
        hasTrackedRoute = true;
      };

      removeStateListener = navigationContainer.addListener(
        'state',
        trackRouteChange
      );
      trackRouteChange();
    },
  };
}
