import { reactNavigationIntegration } from '@callstack/react-native-performance-analytics';

export const navigationIntegration = reactNavigationIntegration({
  logger(message, context) {
    console.log(`[margelo.reactNavigation] ${message}`, context ?? {});
  },
});
