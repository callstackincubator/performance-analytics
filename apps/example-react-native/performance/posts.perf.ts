import { expect } from 'e2e';
import { mock, perf } from 'perfkit-cli';

// The full-featured contract: every config call, in one place. Other contracts show one API each.
perf.mock('GET /posts', mock.generate('Post', { items: 100, seed: 42 })); // type Post in src/api/types.ts
perf.iterations({ warmup: 2, measured: 10 });
perf.runs(2); // two fresh app launches, pooled into one report (`perfkit-cli run --runs n` overrides)
perf.timeout(10 * 60_000); // ms, whole test
// install: 'clear-data' reinstalls the app, which on a physical iPhone resets the developer-profile trust every run, so iOS keeps the installed
// build; Android clears its data. Any option can be per platform like this.
perf.environment({ network: 'online', screen: 'awake', install: { ios: 'keep', android: 'clear-data' } });
// Display times come from the app: PostsScreen reports performance.measure('posts.fcp') when its first frame (the spinner) is drawn and
// performance.measure('posts.lcp') when the posts are. Each runs from the SDK's route-change mark at the tap (see perf.display in the README).
perf.display({ initial: 'posts.fcp', full: 'posts.lcp' });
// These display budgets are scoped to iOS (Android now reports display times too, from the same events, but has none budgeted yet); perf.platform scopes budget/environment calls per platform
perf.platform('ios', () => {
  perf.budget('initialDisplay', { p50: 600, p95: 1000 }); // ms
  perf.budget('fullDisplay', { p50: 1200, p95: 2000 }); // ms
});
perf.budget('cpu', { p50: 50, p95: 70 }); // %
perf.budget('memory', { p50: 90, p95: 100 }); // MB, ~baseline + 15% (Android anon RSS 79/87, iOS phys_footprint 65/74)

// perf.device is the REFERENCE device of the budgets above, not a device choice: budgets are enforced on it and shown as `not enforced` on any
// other device (the test still runs there). Which device runs is `perfkit-cli run --device <name|UDID|serial>`, else the e2e.config.ts target.
// Not set here, so these budgets are enforced on whatever device runs. To mark one, e.g.: perf.device({ ios: { name: 'iPhone 17 Pro', kind: 'simulator' }, android: { name: 'Pixel 8', kind: 'device' } })

// Permissions are not a perf.* call: they live on the target in e2e.config.ts (`app.permissions`) and are granted before every launch,
// so no prompt shows up mid-measurement.
// Run history needs no call either: every run is kept under performance/reports/history/, and a change in device, battery saver,
// thermal status or CPU caps since the previous run of this test shows a warning (`npx perfkit-cli history clear posts` resets it).

perf.describe('posts', () => {
  perf.budget('cpu', { p95: 80 }); // a describe scope replaces the file-level budget for its tests, per metric

  perf('posts screen, 100 posts', async ({ screen, measure }) => {
    await expect(screen.getByTestId('go-to-posts')).toBeVisible(); // starting point: Home

    await measure('open-posts', {
      run: async () => {
        await screen.getByTestId('go-to-posts').tap();
        await expect(screen.getByText('Loaded 100 posts')).toBeVisible(); // full display
      },
      reset: () => screen.getByTestId('back').tap(),
      ready: screen.getByTestId('go-to-posts'),
    });
  });
});
