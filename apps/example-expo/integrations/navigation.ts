import { reactNavigationIntegration } from '@callstack/performance-analytics';

export const navigationIntegration = reactNavigationIntegration({
  logger(message, context) {
    console.log(`[margelo.reactNavigation] ${message}`, context ?? {});
  },
});
