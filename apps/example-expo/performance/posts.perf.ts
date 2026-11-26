import { expect } from 'e2e';
import { mock, perf } from 'perfkit-cli';

// The same `posts` contract as apps/example-react-native, driven through Expo Router.
perf.mock('GET /posts', mock.generate('Post', { items: 100, seed: 42 })); // type Post in src/posts/types.ts
perf.iterations({ warmup: 2, measured: 10 });
// iOS keeps the installed build (clear-data would reset the developer-profile trust on a physical iPhone each run); Android clears its data.
perf.environment({ network: 'online', screen: 'awake', install: { ios: 'keep', android: 'clear-data' } });
// PostsScreen reports performance.measure('posts.fcp') on its first frame and ('posts.lcp') when the posts are drawn.
perf.display({ initial: 'posts.fcp', full: 'posts.lcp' });
// Display events exist on iOS only (Android reports n/a), so these budgets are iOS-only.
perf.platform('ios', () => {
  perf.budget('initialDisplay', { p50: 600, p95: 1000 }); // ms
  perf.budget('fullDisplay', { p50: 1200, p95: 2000 }); // ms
});
perf.budget('cpu', { p50: 50, p95: 70 }); // %
perf.budget('memory', { p50: 120, p95: 140 }); // MB, starting point: re-baseline on your device

perf('posts screen, 100 posts', async ({ screen, measure }) => {
  await expect(screen.getByTestId('go-to-posts')).toBeVisible(); // starting point: Tab One

  await measure('open-posts', {
    run: async () => {
      await screen.getByTestId('go-to-posts').tap();
      await expect(screen.getByText('Loaded 100 posts')).toBeVisible(); // full display
    },
    reset: () => screen.getByTestId('back').tap(),
    ready: screen.getByTestId('go-to-posts'),
  });
});
