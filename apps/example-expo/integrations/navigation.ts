import { reactNavigationIntegration } from 'margelo-analytics-sdk';

export const navigationIntegration = reactNavigationIntegration({
  logger(message, context) {
    console.log(`[margelo.reactNavigation] ${message}`, context ?? {});
  },
});
