import { perf } from '@callstack/cli/regression';
import { expect } from 'e2e';

perf('edit the instance URL', async ({ screen, measure }) => {
  const input = screen.getByRole('textbox').first();
  const url = 'https://example.com';
  await expect(input).toBeVisible();

  await measure('fill-instance-url', {
    run: async () => {
      await input.fill(url);
      await expect(input).toHaveValue(url);
    },
    reset: () => input.clear(),
    ready: input,
  });
});
