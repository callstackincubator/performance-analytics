const path = require('path');
const { getDefaultConfig } = require('@react-native/metro-config');
const { withMetroConfig } = require('react-native-monorepo-config');

const root = path.resolve(__dirname, '../..');

/**
 * Metro configuration
 * https://facebook.github.io/metro/docs/configuration
 *
 * @type {import('metro-config').MetroConfig}
 */
const config = withMetroConfig(getDefaultConfig(__dirname), {
  root,
  dirname: __dirname,
});

config.resolver = {
  ...config.resolver,
  // Watchman recrawls in this monorepo can make Metro miss transitive modules.
  // Use Node FS crawling for deterministic resolution.
  useWatchman: false,
  // Prefer app-local dependencies, then fall back to monorepo root.
  nodeModulesPaths: [
    path.join(__dirname, 'node_modules'),
    path.join(root, 'node_modules'),
  ],
};

module.exports = config;
