import { expect } from 'e2e';
import { perf } from 'perfkit-cli'; // add mock here to use mock.generate / mock.describe

/**
 * Example contract. Edit it for one of your screens (the `perfkit-cli` agent skill can write these for you), then:
 *   npm run perf:mocks      resolve/generate the mock fixtures (no device needed)
 *   npm run perf:build      Release build with mocking enabled
 *   npm run perf:ios        one run on the ios target (perf:android for android)
 *   npm run perf:ios -- performance/example.perf.ts   (one file; files you pass replace the default glob)
 */

/**
 * Configure the performance test.
 */
perf.iterations({ warmup: 1, measured: 10 }); // per run: discarded warmups, then measured iterations
perf.runs(1); // fresh app launches; with more than 1, budgets gate the cross-run p50/p95
perf.budget('cpu', { p50: 30, p95: 50 }); // % of one core (100 = one full core)
perf.budget('memory', { p50: 250, p95: 300 }); // peak MB
// % of frames that missed their deadline, per platform (perf.platform overrides a shared budget for its runs)
perf.platform('ios', () => perf.budget('jank', { p50: 2, p95: 10 }));
perf.platform('android', () => perf.budget('jank', { p50: 5, p95: 15 }));

/**
 * Mock the API responses the screen loads.
 */
// perf.mock('GET /items', mock.generate('Item', { items: 500, seed: 1 })); // needs `type Item = {...}` under src/
// perf.mock('GET /items', mock.describe('500 items, each with a title and a price', { seed: 1 })); // or describe the data in words

/**
 * The performance test.
 */
perf('open the list screen', async ({ screen, measure }) => {
  // 1. reach the starting point (runs once)
  await expect(screen.getByText('Home')).toBeVisible(); // TODO: a locator that proves the app is at the start

  // 2. only `run` repeats; `reset` is required and explicit
  await measure('open-list', {
    run: async () => {
      await screen.getByText('Items').tap(); // TODO: the interaction to measure
      await expect(screen.getByText('Loaded')).toBeVisible(); // TODO: the "fully displayed" signal
    },
    reset: () => screen.getByTestId('BackButton').tap(), // TODO: return to the starting point
    ready: screen.getByText('Home'),
  });
});
