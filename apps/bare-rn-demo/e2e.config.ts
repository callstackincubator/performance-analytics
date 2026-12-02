import type { E2EConfig } from 'e2e';
import { mobile } from '@e2e-dev/mobile';
import { chatgpt } from 'e2e/oauth/chatgpt';
import { perfReporter } from 'perfkit-cli';

export default {
  // Your ChatGPT subscription serves the model; sign in once with `e2e login openai`, `e2e models openai` lists the ids.
  agents: {
    default: {
      model: chatgpt('gpt-6-luna'),
      system: 'You are a thorough QA agent. Verify every outcome.',
    },
  },
  targets: [{ name: 'ios', engine: mobile({ platform: 'ios', device: 'Hur\'s iPhone 17 pro max' }), app: { bundleId: 'org.reactjs.native.example.BareRnDemo' } }, { name: 'android', engine: mobile({ platform: 'android', device: 'SM S908E' }), app: { bundleId: 'com.barerndemo' } }],
  workers: 1,
  tests: ['tests/**/*.e2e.ts', 'performance/**/*.perf.ts'],
  reporters: ['list', perfReporter()],
} satisfies E2EConfig;
