const path = require('path');
const { getConfig } = require('react-native-builder-bob/babel-config');

const root = path.resolve(__dirname, '../../packages/react-native-sdk');

module.exports = getConfig(
  {
    presets: ['module:@react-native/babel-preset'],
    plugins: ['perfkit-cli/babel'],
  },
  { root }
);
