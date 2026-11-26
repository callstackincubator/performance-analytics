import type { E2EConfig } from 'e2e';
import { mobile } from '@e2e-dev/mobile';
import { chatgpt } from 'e2e/oauth/chatgpt';
import { perfReporter } from 'perfkit-cli';

export default {
  // Perf contracts never call the agent, but the fixture requires a model; `e2e login openai` only if you add agent tests.
  agents: {
    default: {
      model: chatgpt('gpt-6-luna'),
      system: 'You are a thorough QA agent. Verify every outcome.',
    },
  },
  // Pick the device with PERFKIT_IOS_DEVICE / PERFKIT_ANDROID_DEVICE (name or UDID). `permissions` are granted before every launch.
  targets: [
    {
      name: 'ios',
      engine: mobile({ platform: 'ios', device: process.env.PERFKIT_IOS_DEVICE ?? 'iPhone 17 Pro' }),
      app: { bundleId: 'margeloanalyticssdk.example' }, // iOS: the simulator can set `photos`, a physical phone cannot grant any permission via settings
    },
    {
      name: 'android',
      engine: mobile({ platform: 'android', device: process.env.PERFKIT_ANDROID_DEVICE ?? 'SM S908E' }),
      app: { bundleId: 'margeloanalyticssdk.example', permissions: { notifications: 'grant' } },
    },
  ],
  workers: 1,
  tests: ['performance/**/*.perf.ts'],
  reporters: ['list', perfReporter()],
} satisfies E2EConfig;
