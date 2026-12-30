import { perfReporter } from '@callstack/cli/regression';
import { mobile } from '@e2e-dev/mobile';
import type { E2EConfig } from 'e2e';

export default {
  targets: [
    {
      name: 'ios',
      engine: mobile({ platform: 'ios' }),
      app: { bundleId: 'com.example.performanceanalyticsexample' },
    },
    {
      name: 'android',
      engine: mobile({ platform: 'android' }),
      app: { bundleId: 'com.example.performanceanalyticsexample' },
    },
  ],
  workers: 1,
  tests: ['performance/**/*.perf.ts'],
  reporters: ['list', perfReporter()],
} satisfies E2EConfig;
