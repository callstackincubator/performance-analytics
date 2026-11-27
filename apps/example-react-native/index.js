import { PerformanceAnalytics } from '@callstack/performance-analytics-react-native';
import { enableScreens } from 'react-native-screens';
import { PERFKIT_HOST, PERFKIT_API_KEY } from '@env';

enableScreens();

const host = PERFKIT_HOST;
const appKey = PERFKIT_API_KEY;
if (!host || !appKey) {
  throw new Error('Set PERFKIT_HOST and PERFKIT_API_KEY in the example .env file');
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
