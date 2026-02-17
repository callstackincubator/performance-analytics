import { PerformanceAnalytics } from 'margelo-analytics-sdk';
import { enableScreens } from 'react-native-screens';

enableScreens();

PerformanceAnalytics.init({
  apiToken: 'demo-token',
  enableBackgroundSampling: false,
});

import { AppRegistry } from 'react-native';
import App from './src/App';
import { name as appName } from './app.json';

AppRegistry.registerComponent(appName, () => App);
