const pkg = require('../../packages/react-native-sdk/package.json');

module.exports = {
  dependencies: {
    [pkg.name]: {
      platforms: {
        // Codegen script incorrectly fails without this
        // So we explicitly specify the platforms with empty object
        ios: {},
        android: {},
      },
    },
  },
};
