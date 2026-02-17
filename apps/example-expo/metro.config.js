const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');
const { withMetroConfig } = require('react-native-monorepo-config');

const root = path.resolve(__dirname, '../..');
const projectRoot = __dirname;

const config = withMetroConfig(getDefaultConfig(projectRoot), {
  root,
  dirname: projectRoot,
});

config.resolver = {
  ...config.resolver,
  useWatchman: false,
  nodeModulesPaths: [
    path.join(projectRoot, 'node_modules'),
    path.join(root, 'node_modules'),
  ],
};

module.exports = config;
