import { expect } from 'e2e';
import { mock, perf } from 'perfkit-cli';

// Display times follow the data: the same screen with 10 and with 1000 mocked posts. fullDisplay (the posts are drawn) grows with the
// count; initialDisplay (the first frame, a spinner) does not. `perf.display` names the app's own measures (see PostsScreen).
perf.iterations({ warmup: 1, measured: 5 });
const install = (process.env.PERFKIT_INSTALL ?? 'clear-data') as 'keep' | 'clear-data' | 'fresh';
perf.environment({ network: 'online', screen: 'awake', install });
perf.display({ initial: 'posts.fcp', full: 'posts.lcp' });

for (const items of [10, 1000]) {
  perf.describe(`posts x${items}`, () => {
    perf.mock('GET /posts', mock.generate('Post', { items, seed: 42 }));

    perf(`posts screen, ${items} posts`, async ({ screen, measure }) => {
      await expect(screen.getByTestId('go-to-posts')).toBeVisible();
      await measure('open-posts', {
        run: async () => {
          await screen.getByTestId('go-to-posts').tap();
          await expect(screen.getByText(`Loaded ${items} posts`)).toBeVisible();
        },
        reset: () => screen.getByTestId('back').tap(),
        ready: screen.getByTestId('go-to-posts'),
      });
    });
  });
}
