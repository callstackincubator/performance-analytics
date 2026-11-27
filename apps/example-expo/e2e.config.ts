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
  // Pick the device with PERFKIT_IOS_DEVICE / PERFKIT_ANDROID_DEVICE (name or UDID).
  targets: [
    {
      name: 'ios',
      engine: mobile({ platform: 'ios', device: process.env.PERFKIT_IOS_DEVICE ?? 'iPhone 17 Pro' }),
      // perfkit-cli reads bundleId as a literal from here. iOS has its own id: Expo's default 'com.anonymous.*' is registered to other teams, so a phone build cannot sign it
      app: { bundleId: 'com.callstack.perfkit.exampleexpo' },
    },
    {
      name: 'android',
      engine: mobile({ platform: 'android', device: process.env.PERFKIT_ANDROID_DEVICE ?? 'SM S908E' }),
      app: { bundleId: 'com.anonymous.exampleexpo', permissions: { notifications: 'grant' } },
    },
  ],
  workers: 1,
  tests: ['performance/**/*.perf.ts'],
  reporters: ['list', perfReporter()],
} satisfies E2EConfig;
