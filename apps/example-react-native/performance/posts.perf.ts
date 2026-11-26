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
// Display events exist on iOS only (Android reports n/a), so these budgets are iOS-only; perf.platform scopes budget/environment calls per platform
perf.platform('ios', () => {
  perf.budget('initialDisplay', { p50: 600, p95: 1000 }); // ms
  perf.budget('fullDisplay', { p50: 1200, p95: 2000 }); // ms
});
perf.budget('cpu', { p50: 50, p95: 70 }); // %
perf.budget('memory', { p50: 90, p95: 100 }); // MB, ~baseline + 15% (Android anon RSS 79/87, iOS phys_footprint 65/74)
perf.budget('fps', { p50: 35, p95: 25 }); // floor: median >= 35, slowest 5% >= 25 (iPhone 17 Pro Max: median swings ~38-60 between runs). Physical device only, skipped with a warning elsewhere

// perf.device: run this file on another device than the e2e.config.ts target names, without editing the config (e.g. a CI job that
// shares the e2e targets but measures on its own device). `perfkit-cli run` gives the file its own e2e run on that device; every test in a
// file must resolve to the same device. A device belongs to one platform, so it is opt-in here to keep the Android run of this file:
//   npm run 
//   PERFKIT_POSTS_DEVICE=<name|UDID|serial> npx perfkit-cli run posts.perf.ts
// Pass a UDID when several simulators share the name (one per iOS runtime). The app must be installed on that device.
const postsDevice = process.env.PERFKIT_POSTS_DEVICE;
if (postsDevice) perf.device(postsDevice);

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
