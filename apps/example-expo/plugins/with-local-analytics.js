const {
  withInfoPlist,
  withPodfile,
  withSettingsGradle,
} = require('expo/config-plugins');

/** Link the native SDK packages from this monorepo when regenerating the example. */
module.exports = function withLocalAnalytics(config) {
  config = withSettingsGradle(config, (mod) => {
    const marker = "include ':performance-analytics-core-cpp'";
    if (mod.modResults.contents.includes(marker)) {
      return mod;
    }
    mod.modResults.contents += `
include ':performance-analytics-core-cpp'
project(':performance-analytics-core-cpp').projectDir = new File(rootProject.projectDir, '../../../packages/core-cpp')
include ':performance-analytics-android'
project(':performance-analytics-android').projectDir = new File(rootProject.projectDir, '../../../packages/android-native-sdk')
`;
    return mod;
  });
  config = withPodfile(config, (mod) => {
    if (mod.modResults.contents.includes("pod 'CallstackPerformanceAnalytics'")) {
      return mod;
    }
    mod.modResults.contents = mod.modResults.contents.replace(
      /target '([^']+)' do\n/,
      "$&  pod 'CallstackPerformanceAnalytics', :path => '../node_modules/@callstack/react-native-performance-analytics/apple'\n"
    );
    return mod;
  });
  config = withInfoPlist(config, (mod) => {
    mod.modResults.BGTaskSchedulerPermittedIdentifiers = [
      'com.margeloanalyticssdk.upload',
    ];
    mod.modResults.UIBackgroundModes = ['fetch'];
    return mod;
  });
  return config;
};
