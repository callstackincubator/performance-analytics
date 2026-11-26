import { defineConfig } from 'perfkit-cli';

export default defineConfig({
  workers: 1, // perf measures on one device
  mocks: { autoGenerate: true }, // `perfkit-cli build` regenerates fixtures whose hash changed
});
