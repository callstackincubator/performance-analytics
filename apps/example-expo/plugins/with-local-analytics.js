const {
  withInfoPlist,
  withPodfile,
  withSettingsGradle,
} = require('expo/config-plugins');

/** Link the native SDK packages from this monorepo when regenerating the example. */
module.exports = function withLocalAnalytics(config) {
  config = withSettingsGradle(config, (mod) => {
    const marker = "include ':analytics-sdk-core-cpp-local'";
    if (mod.modResults.contents.includes(marker)) {
      return mod;
    }
    mod.modResults.contents += `
include ':analytics-sdk-core-cpp-local'
project(':analytics-sdk-core-cpp-local').projectDir = new File(rootProject.projectDir, '../../../packages/core-cpp')
include ':analytics-sdk-android-local'
project(':analytics-sdk-android-local').projectDir = new File(rootProject.projectDir, '../../../packages/android-native-sdk')
`;
    return mod;
  });
  config = withPodfile(config, (mod) => {
    if (mod.modResults.contents.includes("pod 'MargeloAnalyticsNative'")) {
      return mod;
    }
    mod.modResults.contents = mod.modResults.contents.replace(
      /target '([^']+)' do\n/,
      "$&  pod 'MargeloAnalyticsNative', :path => '../../../packages/ios-native-sdk'\n"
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
