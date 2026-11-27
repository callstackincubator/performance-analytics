const { swiftpmConfig } = require('./package.json');

module.exports = {
  // React Native 0.87 reads the SwiftPM product name from this config.
  spm: swiftpmConfig,
  dependency: {
    platforms: {
      ios: {},
      android: {},
    },
  },
};
