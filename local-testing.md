# Testing perfkit-cli locally (iOS)

`perfkit-cli` is `private` and `margelo-analytics-sdk` is not on npm yet, so test with an app **inside this monorepo**, set up like `apps/example-react-native` (bare) and `apps/example-expo` (Expo). `perfkit-cli init` does not add perfkit-sdk to the app; step 3 does that by hand.

## 1. Add the app

Put it under `apps/my-app` and add to its `package.json`:

```json
"dependencies": { "margelo-analytics-sdk": "workspace:*" },
"devDependencies": { "perfkit-cli": "workspace:*", "e2e": ">=0.17.0", "@e2e-dev/mobile": ">=0.9.2" }
```

From the repo root:

```bash
yarn install && yarn build:cli
```

## 2. Configure e2e and run init

Create `e2e.config.ts` with an iOS target: `mobile({ platform: 'ios' })` and `app: { bundleId }`. Then, from the app folder:

```bash
npx perfkit-cli init --api-url https://your.api --platforms ios
```

It adds the mock interceptor, the Babel plugin, the `perf*` scripts, `performance/example.perf.ts` and the device.

## 3. Initialise perfkit-sdk

First thing in the entry file (see `apps/example-react-native/index.js`):

```ts
import { PerformanceAnalytics } from 'margelo-analytics-sdk';

PerformanceAnalytics.init({ host, apiKey, enableBackgroundSampling: false, autoInjectFCP: true });
```

- Bare: `host` and `apiKey` come from `.env` (`PERFKIT_HOST`, `PERFKIT_API_KEY`).
- Expo: from `.env.local` (`EXPO_PUBLIC_PERFKIT_HOST`, `EXPO_PUBLIC_PERFKIT_API_KEY`).

## 4. Write the first test

Create `performance/<name>.perf.ts` with `perf.mock`, `perf()` and `measure({ run, reset, ready })`; see "Writing a contract" in `packages/perfkit-cli/README.md`. Then generate the fixtures:

```bash
npx perfkit-cli mocks
```

## 5. Simulator

```bash
npx perfkit-cli build ios --device "iPhone 18 Pro"
```

```bash
npx perfkit-cli run --target ios
```

## 6. iPhone

### One-time setup

- Xcode → app target → Signing & Capabilities → "Automatically manage signing" with your team.
- `sudo DevToolsSecurity -enable` on the Mac.
- Developer Mode on the phone.
- Phone on the same Wi-Fi as the Mac; allow Local Network when asked.

### Build

```bash
npx perfkit-cli build ios --device "<iPhone name or UDID>"
```

After the first install, trust the developer profile on the phone: Settings → General → VPN & Device Management.

### Check and run

```bash
npx perfkit-cli doctor --device "<iPhone>"
```

```bash
PERFKIT_IOS_DEVICE="<iPhone>" npx perfkit-cli run --target ios
```

You can name the phone with `perf.device('<iPhone>')` in the test instead of the env var.

Optional device conditions, set in the test file. `perf.environment` declares the state the device must be in; perfkit-cli does the strongest thing it can per option (set, check, checklist, or unsupported) and never drops one silently:

```ts
perf.environment({
  screen: 'awake',                 // set: the app keeps the screen on during the run, read back
  lowPower: 'off',                 // check only: turn Low Power Mode off yourself (Settings > Battery)
  network: 'online',               // check only (offline/airplane are a manual checklist on an iPhone)
  cooldown: { timeoutMs: 120000 }, // set: before each run, wait until the thermal state is nominal
});
```

See what will happen before building anything, for either platform or target (`--target device|simulator|emulator`):

```bash
npx perfkit-cli env plan performance/posts.perf.ts --platform ios --target device
npx perfkit-cli env plan performance/posts.perf.ts --platform android
```

The same plan is printed at the start of each run, and the report shows one outcome per option: `set`, `already set`, `set failed`, `checked ok`, `checked failed`, `checklist`, `unsupported` or `skipped`. A failed check or set, a timeout, or an `unsupported` option (every option on an iOS simulator) warns, or fails the test under `enforce: 'fail'` (the default when `CI` is set). Airplane mode, offline and Do Not Disturb stay a manual checklist on an iPhone; the plan prints each step.

Stay near the phone for the run: it must stay unlocked, and you may need to enter the device passcode when iOS asks to allow UI automation (XCUITest automation for the agent-device runner).

## Notes

- Reports go to `performance/reports/` (`report.md`, `index.html`, one JSON per test). On iOS and Android they also show the device state before and after each run, plus each run's cooldown, any thermal changes and the outcome of every `perf.environment` option (`set` / `checked ok` / `checklist` / `unsupported`, so a set and a check read differently). The device state covers thermal, Low Power Mode, battery, brightness, memory, network and Reduce Motion. In the JSON these are `deviceMeta.state`, `cooldown`, `thermal` and `environment`.
- `fps` is `n/a` on iOS. On a simulator, CPU, memory and jank/hitch come from the simulated device, not real hardware.
- Rebuild the app (step 5 or 6) after changing mocks or native code; run `yarn build:cli` after any CLI change.
- Expo: the posts test is still flaky when its reset taps back.
