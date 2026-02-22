import { PerformanceAnalytics } from 'margelo-analytics-sdk';
import { enableScreens } from 'react-native-screens';
import Config from 'react-native-superconfig';

enableScreens();

const appKey = Config.APP_KEY;
if (!appKey) {
  throw new Error('APP_KEY is not defined in the environment variables');
}

PerformanceAnalytics.init({
  apiToken: appKey,
  enableBackgroundSampling: false,
  autoInjectTTI: true,
});

import { AppRegistry } from 'react-native';
import App from './src/App';
import { name as appName } from './app.json';

AppRegistry.registerComponent(appName, () => App);
