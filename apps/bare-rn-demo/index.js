/**
 * @format
 */

import { PerformanceAnalytics } from 'margelo-analytics-sdk';

// Starts the PerfKit SDK. A perf build (`perfkit-cli build`) also switches on lab mode, which streams samples to
// perfkit-cli; that needs nothing here beyond init(). host/apiKey are where normal sessions upload: placeholders
// in this demo (session uploads to it will fail), set your PerfKit instance and ingest key in a real app.
PerformanceAnalytics.init({
  host: 'https://perfkit.example.com',
  apiKey: 'demo-ingest-key',
  enableBackgroundSampling: false,
  autoInjectFCP: true,
});

import './src/api/mocking';
import { AppRegistry } from 'react-native';
import App from './App';
import { name as appName } from './app.json';

AppRegistry.registerComponent(appName, () => App);
