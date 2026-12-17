import { expect } from 'e2e';
import { mock, perf } from 'perfkit-cli'; // add mock here to use mock.generate / mock.describe

/**
 * Configure the performance test.
 */

perf.environment({
  lowPower: 'off',
  screen: 'awake',
  doNotDisturb: true,
  cooldown: {
    timeoutMs: 120000,
  },
  otherApps: 'closed',
  install: 'keep',
});

perf.iterations({ warmup: 1, measured: 10 }); // per run: discarded warmups, then measured iterations
perf.runs(1); // fresh app launches; with more than 1, budgets gate the cross-run p50/p95
perf.budget('cpu', {
  ios: { p50: 40, p95: 45 },
  android: { p50: 75, p95: 80 },
}); // % of one core (100 = one full core)
perf.budget('memory', {
  ios: { p50: 115, p95: 130 },
  android: { p50: 225, p95: 270 },
}); // peak MB
perf.budget('jank', {
  ios: { p50: 10, p95: 15 },
  android: { p50: 70, p95: 80 },
}); // % of frames that missed their deadline
perf.network({ unmocked: 'passthrough' });
// initialDisplay = first frame of the comments screen (spinner), fullDisplay = first frame with the comments; both measured
// by PostCommentsScreen from the SDK's route-change mark at the tap.
perf.display({ initial: 'comments.fcp', full: 'comments.lcp' });

/**
 * Mock the API responses the screen loads.
 */
// perf.mock('GET /items', mock.generate('Item', { items: 500, seed: 1 })); // needs `type Item = {...}` under src/
perf.mock(
  'GET /posts/:id/comments',
  mock.describe('500 comments, each with a id, name, email and a body', {
    seed: 1,
  }),
); // or describe the data in words

/**
 * The performance test.
 */
perf('open the comments screen', async ({ screen, measure }) => {
  // 1. reach the starting point (runs once)
  await screen.getByTestId('go-to-posts').tap();
  await expect(screen.getByText('Loaded 100 posts')).toBeVisible();

  // 2. only `run` repeats; `reset` is required and explicit
  await measure('open-comments', {
    run: async () => {
      await screen.getByTestId('post-1').tap(); // TODO: the interaction to measure
      await expect(screen.getByText('Loaded 500 comments')).toBeVisible(); // TODO: wait until the screen has finished loading (this ends the measured window)
    },
    reset: () => screen.getByTestId('back-PostComments').tap(), // TODO: return to the starting point
    ready: screen.getByText('Loaded 100 posts'),
  });
});
