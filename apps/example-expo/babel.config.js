module.exports = {
  presets: ['babel-preset-expo'],
  plugins: ['perfkit-cli/babel'], // inlines process.env.PERF_* (the perf build's mocking flag)
};
