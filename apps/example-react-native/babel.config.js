const path = require('path');
const { getConfig } = require('react-native-builder-bob/babel-config');

const root = path.resolve(__dirname, '../../packages/react-native-sdk');

module.exports = getConfig(
  {
    overrides: [
      {
        include: path.join(__dirname, 'index.js'),
        plugins: [
          [
            'module:react-native-dotenv',
            {
              path: path.join(__dirname, '.env'),
              allowlist: ['PERFORMANCE_ANALYTICS_HOST', 'PERFORMANCE_ANALYTICS_API_KEY'],
            },
          ],
        ],
      },
    ],
    presets: ['module:@react-native/babel-preset'],
  },
  { root }
);
