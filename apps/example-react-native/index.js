import { PerformanceAnalytics } from 'margelo-analytics-sdk';
import { enableScreens } from 'react-native-screens';
import Config from 'react-native-superconfig';

enableScreens();

const host = Config.PERFKIT_HOST;
const appKey = Config.PERFKIT_API_KEY;
if (!host || !appKey) {
  throw new Error('Set PERFKIT_HOST and PERFKIT_API_KEY in the example .env file');
}

PerformanceAnalytics.init({
  host,
  apiKey: appKey,
  enableBackgroundSampling: false,
  autoInjectFCP: true,
});

import './src/posts/mocking';
import { AppRegistry } from 'react-native';
import App from './src/App';
import { name as appName } from './app.json';

AppRegistry.registerComponent(appName, () => App);
