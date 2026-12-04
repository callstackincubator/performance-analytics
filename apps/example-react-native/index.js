import { PerformanceAnalytics } from '@callstack/react-native-performance-analytics';
import { enableScreens } from 'react-native-screens';
import { PERFORMANCE_ANALYTICS_HOST, PERFORMANCE_ANALYTICS_API_KEY } from '@env';

enableScreens();

const host = PERFORMANCE_ANALYTICS_HOST;
const appKey = PERFORMANCE_ANALYTICS_API_KEY;
if (!host || !appKey) {
  throw new Error('Set PERFORMANCE_ANALYTICS_HOST and PERFORMANCE_ANALYTICS_API_KEY in the example .env file');
}

PerformanceAnalytics.init({
  host,
  apiKey: appKey,
  enableBackgroundSampling: false,
  autoInjectFCP: true,
});

import { AppRegistry } from 'react-native';
import App from './src/App';
import { name as appName } from './app.json';

AppRegistry.registerComponent(appName, () => App);
