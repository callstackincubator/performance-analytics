# perfkit-cli

Agent-native performance contracts on top of the [`e2e`](https://www.npmjs.com/package/e2e) runner. A contract is an e2e test body wrapped in `perf()`: it reaches a starting point, then `measure()` repeats one interaction N times against mock API data that the app receives through an interceptor that exists only in a perf build.

> **CPU, memory, jank and hitch are measured on the device; `initialDisplay` and `fullDisplay` are read from the app's own paint events. All of it comes from perfkit-sdk lab mode, on both platforms (`n/a` wherever the app reports none).** Nothing in a report is generated.
>
> - **cpu**: % of one core (100 = one full core), the process's cumulative CPU-time counter delta over wall time, taken from the two samples that bracket the `run` window. Both platforms: the app's own perfkit-sdk lab mode samples it in-process and streams to a sink perfkit-cli runs (build it with `perfkit-cli build ios` / `build android`; Android reaches the sink over `adb reverse`, nothing is pushed to the device). Android reads `/proc/self/stat` ticks.
> - **memory**: peak MB of the samples inside the window. Android: `RssAnon + VmSwap` from `/proc/self/status` (heap, native allocations, bitmaps, plus the part of them the kernel has swapped out), which leaves out file-backed pages the OS reclaims at will, so it reads lower than the RSS other tools show. Before ticket 4.2 it was anonymous RSS only (see parity below). iOS: `phys_footprint`. The two are not comparable across platforms.
> - **jank** / **hitch**: % of frames in the iteration that missed their deadline, and time lost to those misses in ms per second of window. The SDK sums the frames of each 100 ms tick into one `app.frames` event; the CLI windows them by the iteration's t0..t1 like CPU/RAM, the same code on both platforms. iOS (18+): commit deadlines (`UIUpdateLink`), hitch = presentation time lost. Android: `FrameMetrics` (`TOTAL_DURATION` past `DEADLINE` on API 31+, the refresh-rate budget before), hitch = the summed overrun of the late frames, since `FrameMetrics` has no presentation time. The app's own frames only, not the whole display. `n/a` when the app reported no frames; budgets on them are skipped with a warning then (an idle window has `jank` `n/a` and `hitch` 0).
> - **fps is gone.** The 0.1 decision dropped it: the mean display FPS Android used to report (device-wide, from Perfetto, physical devices only) says little next to jank, and committed-frame counts of a vsync-limited app are not a rate. Budget on `jank` / `hitch`. `perf.budget('fps', …)` is no longer accepted, `perfkit-cli build android` no longer needs Android 12 or the `mobile-dev-fps` binary (`native/` is removed), and the run history schema moved to 5, so runs recorded before are not compared with new ones.
> - Collectors start once per test after `app.open()`; the markers are plain host timestamps around `run`, so measuring never delays it. Android and iOS sample every 100 ms. CPU snaps out to the samples that bracket the window (`windowMs`/`sampleCount` in the report show how wide); memory falls back to those two samples when none lands inside; On Android the window closes when the app stops drawing frames after `run` (a pushed screen is still sliding in when its content appears), not when `run` returns; `run`'s own time is unchanged. There is no outlier trimming; p50/p95 are nearest-rank over the measured iterations (with 5, p95 is the max).

## Install

Set up the prerequisites in the app first; `perfkit-cli init` then installs `perfkit-cli` itself:

```bash
npx e2e init                         # the e2e runner: e2e.config.ts, `e2e` and @e2e-dev/mobile in devDependencies
npm i margelo-analytics-sdk          # the perfkit-sdk (lab mode streams CPU, memory, frames and display events from the app)
npx perfkit-cli init                 # adds perfkit-cli to devDependencies, then wires the project
```

| Peer dependency | Range | Needed for |
| --- | --- | --- |
| `e2e` | `>=0.17.0` | everything (`perf()` registers an e2e test, `perfReporter` is an e2e reporter) |
| `@e2e-dev/mobile` | `>=0.9.2` | everything (the mobile engine `test()` the contracts run on) |
| `ai` | `^7.0.0`, **optional** | generating a fixture with the model. A contract whose fixtures are already cached runs without it |

Peers are lower bounds only (`>=`), so new `e2e` / `@e2e-dev/mobile` releases need no update here; `ai` stays optional. A breaking e2e release is handled by raising the bound, not by listing versions.

Requires Node >= 22.6 (the CLI runs compiled JS; the generator sandbox needs the Node permission model, 22+). Fixture generation reads `agents.default.model` (or its `judge`) from your `e2e.config.ts`, so there is nothing else to configure; sign in the same way as for `agent.act` (`e2e login ...`).

`perfkit-cli init` fails, listing every missing prerequisite with its fix, when one is absent: see [`perfkit-cli init`](#perfkit-cli-init).

## `perfkit-cli init`

```bash
npx perfkit-cli init                # asks each step, then applies
npx perfkit-cli init --dry-run      # print the plan, write and install nothing
npx perfkit-cli init --yes          # accept every default, ask nothing (also the behaviour without a TTY)
npx perfkit-cli init --api-url https://api.acme.dev --platforms ios --device "iPhone 17 Pro" --yes
```

Run it from the project (it finds the nearest `e2e.config.ts`). **Before it asks or writes anything it checks the prerequisites**, and exits non-zero listing every one that is missing, each with the fix:

| Needs | Missing → |
| --- | --- |
| `e2e.config.ts` / `.mts` | `npx e2e init` |
| `e2e` in the app's `devDependencies` | `npm i -D -E e2e` (or `npx e2e init`) |
| `margelo-analytics-sdk` in the app's `dependencies` | `npm i margelo-analytics-sdk`, then rebuild the native code |

The command shown follows your lockfile (`yarn add`, `pnpm add`, `bun add`). If everything is there, `init` **installs `perfkit-cli` itself** as an exact-pinned devDependency (the version of the CLI you ran with: `npx perfkit-cli init` pins what `npx` fetched) with the package manager of your lockfile (`bun.lock`/`bun.lockb`, `pnpm-lock.yaml`, `yarn.lock`, else npm), before it writes any file; a failed install leaves everything untouched. It is skipped when `perfkit-cli` is already in `dependencies` or `devDependencies`, and `--dry-run` prints the command (`$ run …`) without running it. It prints a `perf` logo, then steps through `@clack/prompts` (`text`, `confirm`, `multiselect`, `select`, a `spinner` while it looks for devices and while it writes, and an outro) like `e2e init`. A real run ends with a one-line-per-file summary of what changed; `--dry-run` prints the full plan below. Every step has a flag that skips its question; Ctrl+C at any step writes nothing:

| Step | Flag | Default |
| --- | --- | --- |
| API base URL the interceptor answers for (becomes `origins.default` in the wiring file) | `--api-url <url>` | none: the prompt only hints at the format; left empty, `API_BASE` is written empty (nothing is mocked) and init tells you to set it |
| Enable mocking (wire the interceptor)? | `--mocking` / `--no-mocking` | yes |
| Platforms | `--platforms ios,android` | the platforms of your e2e targets, else both |
| Device, per chosen platform: a `select` (behind a spinner while it looks) of "Let e2e pick", the booted simulators/emulators, connected phones, then shut-down simulators (e2e boots a named one when the run starts), written into that target's `mobile({ device })` in `e2e.config.ts` unless it already has one | `--device <name>` (every chosen platform), `--ios-device <name>`, `--android-device <name>` | the first booted device of the platform (none booted: e2e picks) |
| Where the wiring import goes | `--entry <file>` | `index.js`, or `app/_layout.tsx` for Expo Router |
| Wiring file path | `--wiring <path>` | `src/api/mocking/index.ts` |
| Install the agent skill | `--skill` / `--no-skill` | yes |

It is idempotent and never overwrites a file it did not create; anything it cannot edit safely is skipped and reported with a reason. 
| File | What it does |
| --- | --- |
| `e2e.config.ts` / `.mts` | adds the chosen device as `device: "…"` in each target's `mobile({ platform })` that has none; adds a target (`{ name: '<platform>', engine: mobile({ platform, device }), app: { bundleId } }`) for each chosen platform the config has none for (`e2e init` writes one); replaces `e2e init`'s placeholder app (`Settings`, `com.android.settings`) with the app's own id, read from `ios/*.xcodeproj` (app target's `PRODUCT_BUNDLE_IDENTIFIER`), `android/app/build.gradle(.kts)` (`applicationId`) or Expo's `app.json`, never touching an id you set; `performance/**/*.perf.ts` to `tests`, `perfReporter()` to `reporters` and the `perfkit-cli` import. A missing `tests` key is inserted as `["tests/**/*.e2e.ts", "performance/**/*.perf.ts"]` (a `tests` key replaces e2e's default glob, so the default is kept) and a missing `reporters` key as `["list", perfReporter()]`. It skips with a reason only when `tests`/`reporters` is not a literal array or there is no `export default { ... }` object |
| `performance/example.perf.ts` | one example contract (`perf.iterations` (1 warmup, 10 measured), `perf.runs(1)`, `cpu`/`memory` budgets, per-platform `jank` budgets (`perf.budget('jank', { ios, android })`), a `perf.environment` line, commented `perf.mock` lines (`mock.generate`, `mock.describe`), `TODO` locators; no device or build: the device is the e2e target's `mobile({ device })`, builds are always Release), created only if missing |
| `src/api/mocking/index.ts` | the `startPerfMocking({ origins, bundle })` guard behind `PERF_MOCKING`, with your API base URL as `API_BASE` and `origins.default`; add one `origins` entry per extra host (`auth: AUTH_BASE`). Created only if missing; this path keeps it out of the type context `mock.describe` reads from `src/api` |
| entry file | adds `import "<wiring>"` as the first import of `index.js` (or the Expo Router layout), unless it already imports the wiring file |
| `perf.config.ts` | not written: `perfkit-cli build` works the command out itself, and the device lives in `e2e.config.ts`. The file is an optional override, see [Building](#building) |
| `babel.config.js` | adds `'perfkit-cli/babel'` to `plugins` (Expo and bare React Native); creates the file when the project has none (`babel-preset-expo` for Expo, `@react-native/babel-preset` for bare). Nothing to install: the plugin ships with `perfkit-cli` |
| `package.json` | adds `perfkit-cli` to `devDependencies` (see above) and the scripts that do not exist yet: `perf:ios` / `perf:android` (`perfkit-cli run --target <e2e target name>`, one per chosen platform), `perf:mocks`, `perf:build` (`perfkit-cli build ios`) and `perf:build:android` |
| `.gitignore` | adds `performance/reports/` (run reports), `.perf/` (the build manifest, local to your machine) and `performance/generated/__bundle__.js` (the mock bundle, derived from the committed fixtures on every build), each unless it is already ignored |
| `.agents/skills/perfkit-cli/` | the agent skill shipped with the package, plus a `.claude/skills/perfkit-cli` symlink to it for Claude Code (the layout `npx skills add` produces). These files are perfkit-cli's own: re-run `perfkit-cli init` after upgrading to refresh them. Skip with `--no-skill` |

Dry-run output looks like:

```text
~ modify  e2e.config.ts
    + tests: ["tests/**/*.e2e.ts", "performance/**/*.perf.ts"]
    + reporters: ["list", perfReporter()]
+ create  performance/example.perf.ts
+ create  src/api/mocking/index.ts
~ modify  index.js
    + import "./src/api/mocking";  (first import: ...)

next:
  - set API_BASE in src/api/mocking/index.ts to your API origin (left empty, so nothing is mocked yet)
```

The example contract fails until you replace its `TODO` locators.

### Agent skill

Like e2e, perfkit-cli ships a skill for coding agents in the package (`skills/perfkit-cli/SKILL.md`). It turns a plain-words request ("measure how long the user list takes to open with 900 users") into a contract, then generates the fixtures, builds and runs it.

- `perfkit-cli init` copies it to `.agents/skills/perfkit-cli/` and links `.claude/skills/perfkit-cli/` to it. Re-run init after upgrading perfkit-cli to refresh it.
- `npx skills add callstack/perfkit-cli` installs it from the repository instead.
- `npx perfkit-cli guide` prints it from the installed package.

For agents that need an explicit pointer, add this to your project instructions (init leaves them unchanged):

```md title="AGENTS.md"
Performance tests use perfkit-cli; read .agents/skills/perfkit-cli/SKILL.md before writing or running one.
```

## Writing a contract

Files live in `performance/<name>.perf.ts`.

```ts
import { expect } from 'e2e';
import { mock, perf } from 'perfkit-cli';

// Config: scoped calls, run while the file loads. They apply to the perf() tests registered after them.
perf.mock('GET /users', mock.generate('User', { items: 900, seed: 42 }));
perf.iterations({ warmup: 2, measured: 5 });
perf.budget('fullDisplay', { p50: 500, p95: 800 });

perf('user list, 900 rows', async ({ agent, screen, measure }) => {
  await agent.act('open the Home tab');                       // reach the start; runs once
  await expect(screen.getByText('Open user list')).toBeVisible();

  await measure('open-list', {
    run: async () => {                                           // the ONLY thing that is repeated and measured
      await screen.getByText('Users').tap();
      await expect(screen.getByText('Loaded 900 users')).toBeVisible();
    },
    reset: () => screen.getByTestId('BackButton').tap(),         // required, explicit: back to the start
    ready: screen.getByText('Open user list'),               // asserted visible after every reset
  });
});
```

The device and the build are **not** in the contract: the device is the e2e target's `mobile({ device })` (see [Device](#device-e2econfigts)), and perf builds are always Release.

**`perf(title, body)`** registers an e2e test tagged `perf`. Per test it resolves the mock fixtures, checks the build against them, launches the app fresh on the test's contract, runs `body`, then writes the report (even when the test fails).

**`measure(name, { run, reset, ready })`** runs `warmup + measured` iterations. In each: `run`, then `reset`, then (if given) `expect(ready).toBeVisible()`. Only the loop repeats, and only `run` is the measured interaction. `reset` is a required function: nothing resets the app for you, so swap `agent.act` for deterministic taps whenever you can (an agent reset costs seconds per iteration, even from the replay cache). `ready` is optional in the types; give it anyway, since it proves the reset worked and it is what lets e2e's replay cache record an `agent.act` reset. If `run`, `reset` or `ready` fails, the iteration and the test fail (a failed `run` skips `reset`). End `run` with an `expect(...)` on the "fully displayed" signal so the iteration ends when the content is there. `measure()` also takes `iterations` and `budgets`; they override the scope's for that one measure.

### Scoped config

| Call | Meaning |
| --- | --- |
| `perf.mock(route, spec)` | route → `mock.generate(...)` / `mock.describe(...)`. Forms: `GET /users` (the `default` origin), `GET api:/users` (an alias from the app's `origins`), `GET https://cdn.example.com/feed` (literal origin); `:id` segments (`GET /users/:id`) match any one segment and serve one body. No query string. A request no mock serves follows `perf.network({ unmocked })` (503 by default); see [docs/mock-interception.md](../../docs/mock-interception.md) |
| `perf.network({ unmocked })` | what happens to a request no mock serves (a route the test does not mock, or any other http(s) origin): `'block'` (default) answers 503 with one warning, so the run never reaches the real network; `'passthrough'` sends it to the real network. Either way every such request is recorded with a timestamp, and the report flags the run (CLI summary, `report.md`, `index.html`, `network` in the JSON) when one starts or is still in flight inside a measured window. An inner scope replaces an outer one. It is carried in the build bundle: changing it needs `perfkit-cli build` again. See [docs/mock-interception.md](../../docs/mock-interception.md#requests-no-mock-serves) |
| `perf.iterations({ warmup, measured })` | default `{ warmup: 1, measured: 5 }`. Only measured iterations feed the percentiles |
| `perf.runs(n)` | default `1`. Repeats the whole test `n` times, each a fresh app launch with its own warmup + measured iterations. The report shows every run as its own table plus p50/p95 across runs, **pooled** (all measured iterations) and **median of runs** (HTML has a toggle). Budgets gate the pooled aggregate. `perfkit-cli run --runs n` overrides it. Every `perfkit-cli run` writes a new `performance/reports/<test>-<timestamp>.json`; earlier ones are kept |
| `perf.budget(metric, { p50?, p95? })` or `perf.budget(metric, { ios?: { p50?, p95? }, android?: { p50?, p95? } })` | `metric` is `initialDisplay`, `fullDisplay` (ms; skipped with a warning where there is no value), `cpu` (% of one core), `memory` (peak MB), `jank` (% of frames past their deadline) or `hitch` (ms lost to them per second). `jank`/`hitch` are skipped with a warning where unavailable (`jank` reads `n/a` when no frames were drawn in the window). Exceeding a budget fails the test. The per-platform form is the same as `perf.platform('ios', () => perf.budget(…))` for each key (scope merging included); an unknown platform key, or `p50`/`p95` mixed with platform keys, throws at load |
| `perf.display({ initial?, full? })` | the names of the app's own `performance.measure` (or `performance.mark`) whose **end** is the screen's initial and full display, e.g. `perf.display({ full: 'posts.lcp' })`; inner scopes merge over outer ones per key. `fullDisplay` = time from the start to the end of `full`; `initialDisplay` = the same to `initial`, which defaults to the SDK's `app.fcp` on a cold launch (declare it to get one on navigation iterations). The start is `app.launchStart` on a cold launch, and on an in-app navigation the SDK's React Navigation route-change mark (stamped on the device at the interaction), see [Display metrics](#display-metrics-initialdisplay-fulldisplay). Missing event → `n/a`. `measure(name, { display })` overrides it for one measure. Both platforms |
| `perf.timeout(ms)` | test timeout, default 20 minutes |
| `perf.device({ ios?: { name, kind: 'simulator' \| 'device', os? }, android?: { name, kind: 'emulator' \| 'device', os? } })` | the **reference device**: the one this scope's budgets were measured on. It does **not** pick the device a test runs on (that is `run --device`, else `mobile({ device })`) and never fails a run. Budgets are enforced on the reference device and shown as `not enforced` on any other; no `perf.device` means enforced everywhere. See [Reference device](#reference-device-perfdevice) |
| `perf.environment(config)` | the state the device must be in, for the tests in this scope (overrides `perfReporter({ environment })` per key; any option can be per platform). Options: `network` (`online` \| `offline` \| `airplane`), `lowPower: 'off'`, `screen: 'awake'`, `doNotDisturb`, `otherApps: 'closed'`, `install`, `apk`, `app`, `cooldown: { timeoutMs? }`, `enforce` (`warn` \| `fail`; default `fail` with `CI`). For each option and target perfkit-cli does the strongest thing available (set, check, checklist or unsupported, never silent): see [what perf.environment does per target](#what-perfenvironment-does-per-target) |
| `perf.platform('ios' \| 'android', body)` | `perf.budget` / `perf.environment` calls in the synchronous `body` apply to that platform's runs only and win over the same scope's platform-independent calls (e.g. display budgets on iOS only, since Android reports n/a). In `perf.environment` any option can also be per platform: `{ install: { ios: 'keep', android: 'clear-data' } }`. The device environment the report records is the effective one for the platform that ran |
| `perf.describe(title, body)` | a scope: calls inside apply to its tests only. The body is synchronous. Reports and `perfkit-cli mocks` show `describe › test` |

Full titles (`describe › test`) must be unique across `performance/`: runs select tests by them and reports are matched by them. Every command that loads contracts fails early, naming the files, when two tests share one.

- **Where.** At the top of the file (the file's own scope) or inside `perf.describe`. Calls take effect for the `perf(...)` tests registered **after** them, so put them before the tests.
- **Inheritance.** A test sees file scope → enclosing describes (outermost first). Inner scopes override: `perf.mock` per route, `perf.budget` per metric, `perf.iterations`, `perf.timeout` and `perf.device` replace. One file's scope never leaks into another file.
- **Only at load time.** Like e2e's `describe`, they run while the file is imported. Calling one inside a running test body throws (`perf.mock() was called while a perf test is running…`).
- **Why this shape.** `perfkit-cli mocks` resolves fixtures by importing the file only: no device, and the test bodies never run, because everything a fixture needs is declared by statements that run at import.

```ts
perf.describe('user list', () => {
  perf.mock('GET /users', mock.generate('User', { items: 900, seed: 42 })); // one mock, shared by both tests
  perf.iterations({ warmup: 2, measured: 5 });
  perf.budget('fullDisplay', { p95: 800 });

  perf('opens', async ({ screen, measure }) => { /* … */ });
  perf('opens again, tighter', async ({ screen, measure }) => { /* … */ });
});
```

### App start (`perf.startup`)

```ts
import { perf } from 'perfkit-cli';

perf.startup();
```

Every iteration stops the app and starts it again, and is measured from the start of the process until the first paint (`initialDisplay`), with CPU, memory, jank and hitch over the same stretch. To also measure when the first screen is really there, name the app's own `performance.measure` that ends it: `perf.display({ full: 'home.lcp' })` above the call.

**A project without any contract runs this test by default**, so `build`, `run`, `compare` and `pack` work before you write one. Requests are not mocked there. Name the measure in `perf.config.ts` then: `export default { startup: { full: 'home.lcp' } }`. The example `init` writes counts as a contract: delete it, or add `perf.startup();` to it.

#### When to use `perf.describe`

Use **file-level calls with plain `perf()`** when every test in the file shares the same mocks, iterations and budgets. That's the common case: one screen with one data setup, often a single test per file.

Use **`perf.describe`** when one file holds tests that need different settings:

| Use case | Shape |
| --- | --- |
| The same screen at several data sizes | `describe('100 users')`, `describe('3000 users')`, each with its own `perf.mock` and `perf.budget` |
| Several interactions on one dataset, with different budgets | One shared `perf.mock` at file level; one `describe` per budget group (e.g. "open list" ≤800ms, "scroll" ≤1200ms) |
| A stress variant next to the normal case | The normal settings at file level; a `describe('stress')` that overrides `perf.iterations` and `perf.budget` |
| Comparing variants (HTTP clients, list implementations) | One `describe` per variant (fetch / axios / react-query), each mocking its own route |

```ts
// file level: shared by every test below
perf.mock('GET /users', mock.generate('User', { items: 900, seed: 1 }));
perf.budget('fullDisplay', { p95: 800 });

perf('open list', async ({ screen, measure }) => { /* … */ });

perf.describe('stress', () => {
  perf.mock('GET /users', mock.generate('User', { items: 3000, seed: 1 })); // overrides this route only
  perf.budget('fullDisplay', { p95: 1500 });
  perf('open list, 3000 rows', async ({ screen, measure }) => { /* … */ });
});
```

A file that never needs two setups never needs `perf.describe`.

**Deprecated, kept for one release:** `perf(title, options, body)` with `{ data, iterations, budgets, timeout }`. It still works and its fields override the scopes for that one test; the type is marked `@deprecated`. `device` and `build` are no longer options: the device is one fact about the e2e target, so it lives in `e2e.config.ts` and is not repeated per scope.

### Device (`e2e.config.ts`)

The device is the e2e target's own, the same one e2e drives:

```ts
targets: [
  { name: 'ios', engine: mobile({ platform: 'ios', device: 'iPhone 17 Pro' }), app: { bundleId: 'com.acme.app' } },
  { name: 'android', engine: mobile({ platform: 'android', device: 'emulator-5554' }), app: { bundleId: 'com.acme.app' } },
],
```

- **Written by init.** `perfkit-cli init` lists the simulators/emulators (booted first; a shut-down one is booted by e2e when the run starts) and connected phones (`agent-device devices`, else `xcrun simctl list devices available -j` and `adb devices -l`; that fallback cannot see a physical iPhone) and writes the one you pick into the target, unless that `mobile({...})` already has a `device`.
- **Enforced**, exact match: compared case-insensitively with whitespace collapsed; `iPhone 17` does not match `iPhone 17 Pro`. The device of the e2e agent-device session (else the booted simulators) must match the target's `device` (a name, a UDID or an adb serial). A mismatch fails the test right after the app opens, before measuring, with a message that names both devices; the report records the actual device. A target with no literal `device` (none, a list, an expression) is not checked.
- **Which device a test runs on.** `perfkit-cli run --device <x>` > `mobile({ device })` in `e2e.config.ts`. `perf.device` takes no part in the choice (it used to; see [Reference device](#reference-device-perfdevice)).
- **Builds are always Release.** There is no build type: the report says `build: release`.

### Reference device (`perf.device`)

Absolute budgets only mean something on the device they were measured on. `perf.device` names that **reference device**; it is not a requirement and not a device choice.

```ts
perf.device({
  ios: { name: 'iPhone 17 Pro', kind: 'simulator' }, // kind: 'simulator' | 'device'
  android: { name: 'Pixel 8', kind: 'device', os: 'Android 15' }, // kind: 'emulator' | 'device'; os is optional
});
perf.budget('fullDisplay', { p95: 1200 });
```

- **Any device can run the test** (`run --device <x>`, else `mobile({ device })`). Nothing fails because of the device.
- **On the reference device** budgets are enforced as before: pass or fail, and the exit code.
- **On any other device** one warning is printed, e.g. `reference device Pixel 8, ran on Pixel 6: budgets not enforced`, and every budget is shown as `not enforced` in the console, the HTML report and the JSON (`measures[].budgets[].notEnforced`): neither pass nor fail, not counted in the exit code. Errors, `perf.environment` enforcement and everything else are unchanged. The report records the device that ran (`runDevice`) and the reference (`reference`: `device`, `enforced`, `message`, `warnings`).
- **No `perf.device`:** budgets are enforced on every device, as before.
- **The only shape** is one object per platform (either key optional), and `kind` is required, so a simulator is never taken for a phone. TypeScript rejects `emulator` under `ios` and `simulator` under `android`, and the same is checked at load. A string, a top-level `{ name, kind }` or a string per platform throws at load with the line to migrate to, e.g. `perf.device('iPhone 17 Pro') is no longer supported: use perf.device({ ios: { name: 'iPhone 17 Pro', kind: 'simulator' } })`.
- **What matches.** Same platform, same kind and same model. `name` is the device's name or model, exact, case-insensitive (`iPhone 17` does not match `iPhone 17 Pro`; an AVD `Pixel_8` counts as `Pixel 8`), or a UDID / adb serial. `os` is optional: same model on another OS version still enforces, with a warning.
- **`compare` is unchanged:** it ignores budgets on both sides.
- **Don't pick the numbers by hand:** [`perfkit-cli budget capture`](#capturing-budgets-perfkit-cli-budget-capture) measures on the reference device and writes budgets and `perf.device` together.
- `perfkit-cli doctor` and `perfkit-cli env plan` show the reference device(s) the contracts declare and whether the connected device is one.

### Capturing budgets (`perfkit-cli budget capture`)

Budgets are optional, and picking numbers by hand is guesswork. `budget capture` measures the tests on one device and writes the numbers into the contract, **together with `perf.device` naming that device**, so the git diff shows both changing and a budget never sits next to a device it was not measured on.

```bash
npx perfkit-cli budget capture ios posts --device "iPhone 17 Pro"     # on main: measure, write, review the diff, commit
npx perfkit-cli budget capture android --runs 8 --headroom 15 --dry-run
```

`perfkit-cli budget capture [ios|android] [test filters...] [--runs <n>] [--headroom <pct>] [--device <device>] [--replace-reference] [--dry-run]`

- **Capture on `main`, commit the change, use [`compare`](#comparing-against-a-base-perfkit-cli-compare) on branches.** A captured budget is the absolute limit `run` enforces on the reference device from then on; `compare` always measures its base fresh and never reads budgets, so capturing does not feed it. Capture on a branch only to make a deliberate change to the numbers.
- **What is measured.** `--runs n` app launches (default 5) of the test on one device (`--device`, else the e2e target's), through an ordinary `perfkit-cli run --runs n --device …`. p50 and p95 of every metric are **pooled over every measured iteration of every launch** (the report's `crossRun.pooled`); with several `measure()` calls in a test the worst one per stat is used, because a budget is checked against each. The build must already be on the device or kept (`perfkit-cli build`), as for `run --device`.
- **Headroom and rounding.** `--headroom pct` (default 20) is added to p50 and p95, then the result is rounded **up** per unit: display times to 5 ms (under 100), 10 ms (under 1000) or 50 ms; `cpu` and `memory` to 1; `jank` to 0.5; `hitch` to 1. A budget is a limit, not a baseline, and is never 0.
- **`perf.device` is never typed.** It is written from the device that ran (`referenceFromRunDevice`: name, `kind`, `os`). For the platform being captured:

  | `perf.device` for this platform | result |
  | --- | --- |
  | not set | written, with the budgets |
  | the same reference device (`matchReference`) | only the numbers change; `perf.device` stays as written (another OS version only warns) |
  | a different device | **refused**, nothing is measured or written; `--replace-reference` makes this device the reference |

  Budgets and device always change together: if a write cannot include both (see placement), nothing is written.
- **Per platform.** Capturing `ios` never changes android's budgets or reference device. A platform-independent budget `{ p50, p95 }` becomes `{ ios: <new>, android: <old> }`, so android keeps its value; a test with no budget gets `{ ios: … }` only.
- **No data, no budget.** A metric with no samples (`hitch` and `jank` without frames, display times without `perf.display`) is skipped and listed with the reason; an existing budget for it is left alone.
- **`--dry-run`** measures, prints the diff and writes nothing.
- **The edit is made with the TypeScript parser** (the project's own `typescript`, an optional peer dependency): the file's formatting and comments outside the edited calls stay as they are, and an edit that would leave a syntax error is not written.

**Where the calls go.** A metric that already has a budget for the platform is edited where it is declared (the nearest `perf.budget` in the test's scope chain, including inside `perf.platform`). A metric without one gets a new `perf.budget` in the **test's own scope**: its innermost `perf.describe`, else the file level, above the first test of that scope, under a one-line comment saying where the numbers came from. `perf.device` goes with the budgets (the outermost scope written), or is edited where it is declared.

**A scoped call applies to every test under it**, so capture refuses, writes nothing and names the tests when one call would reach a test that was not measured in this capture, or tests that measured different numbers (including one `perf()` call in a loop that registers several tests). Give those tests their own `perf.describe(...)`, or capture them together when equal numbers are fine.

### Permissions (`e2e.config.ts`)

A permission prompt that appears mid-run would sit on screen during measurement and skew it, so grant permissions up front. **e2e owns this**: set `app.permissions` on the target (names: `camera`, `microphone`, `photos`, `contacts`, `notifications`, `calendar`, `location`, `reminders`, `motion`, `siri`, `media-library`; states `grant`, `deny`, `reset`). e2e sets them before every fresh launch, so no prompt appears. perfkit-cli has no option of its own.

```ts
{ name: 'ios', engine: mobile({ platform: 'ios' }), app: { bundleId: 'com.acme.app', permissions: { camera: 'grant', notifications: 'grant' } } },
```

- **iOS** (simulator only): `perfkit-cli run` launches with `device.openApp({ relaunch: true })`, which e2e presets for. Nothing else to do.
- **Android**: perfkit-cli launches through a `perf://` deep link (`openLink`), which e2e does not preset, so perfkit-cli reads the literal `app.permissions` of the target from `e2e.config.ts` and applies them with `device.setPermission` after `am force-stop` and before the launch (also after `app.clearState()`, whose `pm clear` revokes them). Only literal `name: 'state'` entries are read; a computed map is ignored.
- **Fails loudly**: an unknown name or a failing change fails the test before the app starts. `deny` on Android revokes the permission, so the OS asks again; use `grant` to avoid a prompt.
- **Not covered**: a physical iPhone (e2e's permissions are simulator-only; grant by hand beforehand), and prompts the app raises after launch for something not listed.

### Mocks

```ts
mock.generate('User', { items: 900, seed: 42 })   // shape = `type User` / `interface User` found under src/
mock.describe('300 users, very long names (40+ chars), 10% missing avatars', { seed: 7 })
```

- `mock.generate(type, { items, seed? })`: you know the count; the shape comes from a TypeScript `type`/`interface` in `src/` (nested declarations in the same file are followed). `items` must be a non-negative integer.
- `mock.describe(description, { seed? })`: plain words; the model picks the count and shape from the type declarations under `src/api` (files in a `mocking/` directory are excluded).
- `seed` defaults to `0`; always set it. The model writes a deterministic generator `(i, rng) => item` **once**; the data is generator × seed, validated against the type (generate) and for internal consistency before it is stored.

## Fixtures and caching

Fixtures are written to `performance/generated/*.mock.json`: the data, the generator source and a `meta` block (route, hash, input, options, owner, model, timestamp) so a fixture can be audited and reproduced. Commit them. `perfkit-cli build` copies the ones its tests use into `performance/generated/__bundle__.js` (gitignored); the fixtures stay the source of truth.

**Hash.** A fixture's identity is `sha256` of: for `generate`, the normalised type declarations + options; for `describe`, the description + options + the normalised API type declarations. Comments and whitespace are stripped before hashing, so formatting-only edits do not change it. Same hash with a file on disk: reused, no model call. Changed hash: one model call, and the stale fixture is removed.

**Owner cleanup.** Each fixture records `meta.owner`, the title of the `perf()` test that generated it. When a hash changes, only that owner's old fixtures for that route are deleted; another test's fixtures survive even when they share a route and type (900 vs 3000 users). A fixture any current contract still uses is never deleted, so two tests with the same type and options share one file safely, even when you build or generate for one of them only. Fixtures from before owners existed fall back to matching route + input + options. Only `*.mock.json` files directly inside `performance/generated/` are ever touched.

```bash
npx perfkit-cli mocks                          # resolve (generate or reuse) every contract's fixtures, no device needed
npx perfkit-cli mocks user-list.perf.ts   # only these contract files (names in performance/)
npx perfkit-cli mocks --grep "900 rows"        # only contracts whose title contains the text (case-insensitive)
npx perfkit-cli mocks --prune                  # after resolving ALL contracts, delete *.mock.json that no contract uses
```

`--prune` needs every contract to know what is unused, so it cannot be combined with files or `--grep`. Contracts are imported in collect-only mode: no device, no test run, and the test bodies never execute. Each test's mocks come from its scope chain, so a mock declared in a `perf.describe` or at file level is resolved for every test it applies to.

## Running and building

```bash
npx perfkit-cli build ios                 # Release build with mocking enabled (simulator)
npx perfkit-cli build android
npx perfkit-cli build ios --device "iPhone 17 Pro Max"     # a specific simulator or iPhone (name or UDID)
npx perfkit-cli build android --device emulator-5554       # a specific running emulator or phone (serial, name or AVD name)
npx perfkit-cli run --target ios --device "iPhone 17"      # the same build on another simulator/phone, no rebuild (see below)
npm run perf:ios                   # = perfkit-cli run --target ios = e2e run 'performance/**/*.perf.ts' --target ios
npm run perf:ios -- performance/user-list.perf.ts   # only that file
npm run perf:android
```

**`perfkit-cli run --target <name> [files...] [e2e run flags]`** runs `e2e run` on `performance/**/*.perf.ts` when you pass no files; any files you pass (paths, directories, globs, bare names) **replace** that default. **Exactly one `--target`** is required: a perf run measures one target at a time. Without it, with several (`--target ios --target android`, `--target ios,android`) or with a name `e2e.config.ts` does not have, `run` exits with code 2 before any device work and lists the target names from `e2e.config.ts`. Every other flag goes to `e2e run` untouched (`--grep`, `--no-cache`, `--workers`, …). Builds stay one platform per invocation (`perfkit-cli build ios|android`).

**`--device <name|UDID|serial|AVD>`** (alias `--udid`) runs on that device instead, resolved like `build --device` and `compare --device`. Precedence: **`--device` > `mobile({ device })`** (the flag puts every selected file on that device in one run; `perf.device` is not a device choice, see [Reference device](#reference-device-perfdevice)). It must be a device of the `--target`'s platform. A Release build does not depend on the device it was installed on (the same APK installs on any arm64 phone, a simulator `.app` on any simulator), so switching devices needs no rebuild: `perfkit-cli build` keeps a copy of the app it installed in `.perf/build/<platform>/`, and records it, the tests it bundled and the devices that have it in `.perf/build-manifest.json` (`builds.<platform>`). On `run --device X`:

| State | What happens |
| --- | --- |
| X has that build (`build` or an earlier `run --device` put it there, and the app is still installed) | runs, installs nothing |
| the app is missing on X, or something else is there | installs the kept copy, says so, runs. An in-place install keeps the app's data |
| no build was made, or no copy was kept (e.g. `build` without `--device`) | stops (exit 2) with the reason and `perfkit-cli build <platform> --device X` |
| contracts changed since the build (mocks, the `unmocked` policy, a test the build lacks) | stops with `rebuild: contracts changed since the build…` and the same command |
| the kept iOS build is for a simulator and X is a phone, or the reverse | stops, asking for a build for that kind of device |
| installing on a physical iPhone fails (a build signed for another phone or team) | says **rebuild for this phone** with the command, plus the installer's own text |

A shut-down simulator is booted; an Android emulator must be running (the check and install need adb). A custom `build` command in `perf.config.ts` is not touched: the kept copy is whatever it installed on the `--device` it was given.

> **The `--` before files.** `npm run perf:ios -- performance/user-list.perf.ts`: npm keeps anything before `--` for itself. A flag such as `--runs 3` needs it too.

Free disk space matters; stop on "No space left on device". See [Building](#building) for what `perfkit-cli build` runs.

### Building

`perfkit-cli build ios|android` runs a **build command** with the mocking flag passed through the environment. Only this build contains the interceptor; a normal build has none, because the app requires `perfkit-cli/native` only inside a guard on the flag.

Before the build command runs, `perfkit-cli build` makes the fixtures of the selected tests current and writes the mock bundle:

- **Filters.** `perfkit-cli build ios user-list.perf.ts "900 rows"` bundles only the tests whose file name or title matches (default: all).
- **`workers`** in `perf.config.ts` (`export default { workers: 1 }`): passed to `e2e run` as `--workers`. Precedence: `--workers` flag, then this, then `workers` in `e2e.config.ts`. More than one worker with `perf.runs(n)` / `--runs n` (n > 1) is an error.
- **`mocks.autoGenerate`** in `perf.config.ts` (`export default { mocks: { autoGenerate: false } }`): `true` (default) regenerates stale or missing fixtures; `false` fails and asks you to run `perfkit-cli mocks`.
- **Outputs.** `.perf/build-manifest.json` and `performance/generated/__bundle__.js`, both gitignored. `--dry-run` writes neither.
- **`perfkit-cli run` never generates**, and exits with code 2 before any device work if a selected test isn't in the bundle. How contracts are selected and checked: [docs/mock-interception.md](../../docs/mock-interception.md).

```bash
npx perfkit-cli build ios --dry-run       # print the resolved command, cwd and env; run nothing
npx perfkit-cli build ios --verbose       # unrecognised args are appended to the build command
```

**Always Release, command worked out for you.** With no `perf.config.ts` command, perf picks by `package.json`:

| Project | iOS | Android |
| --- | --- | --- |
| Expo (`expo`) | `npx expo run:ios --configuration Release` | `npx expo prebuild --platform android` when `android/` is missing, then `./gradlew installRelease --init-script <perfkit-cli>/android/perf.init.gradle` (`expo run:android` cannot take Gradle flags) |
| bare React Native (`react-native`) | `npx react-native run-ios --mode Release --no-packager` | `npx react-native run-android --mode release --no-packager --extra-params "--init-script <perfkit-cli>/android/perf.init.gradle"` |

**`--device <device>`** (alias `--udid`, also accepted after `--`) names the simulator, emulator or phone to build for and install on, looked up by name, UDID, adb serial or AVD name. Without it the build goes to the device the e2e target configures (`mobile({ device })`); if that one is not connected or running, perfkit-cli warns and builds without naming a device. perfkit-cli passes it on in each tool's own form: `expo run:ios --device <UDID>`, `run-ios --udid <UDID>`, `run-android --device <serial>`, and `ANDROID_SERIAL=<serial>` for Gradle. An emulator must be running; an iPhone build needs signing (below). With several Android devices connected `--device` is required (Gradle would install on all of them). `--no-packager` skips Metro (a Release build embeds its bundle), so a busy port 8081 never prompts. `perfkit-cli/babel` inlines `PERF_MOCKING`.

**Android.** The init script `android/perf.init.gradle` adds the `perf://` intent filter to the merged release manifest only when `PERF_MOCKING=1`; your `android/` project is not edited. Gradle installs on every connected device, so name one with `--device` when several are attached. A custom `build.android` command must pass `--init-script <perfkit-cli>/android/perf.init.gradle` itself. Details and the spaces-in-path limit: [docs/mock-interception.md](../../docs/mock-interception.md).

**Real iPhone: signing.** iOS CPU and memory stream from the app to a sink on this Mac (perfkit-sdk lab mode), so no debugger and no `get-task-allow` entitlement is needed; the phone must reach the Mac over the network (Local Network allowed). To sign: Xcode > app target > Signing & Capabilities > "Automatically manage signing" and pick a Team (a free personal team works), then trust the profile on the phone (Settings > General > VPN & Device Management). The agent-device UI runner is signed separately: see "Real iPhone: the UI runner" below. Enable `sudo DevToolsSecurity -enable`. The phone must be unlocked, on the same Wi-Fi as the Mac, with Developer Mode on. There is no build type: perf builds are always Release, so a perf run never measures a Debug binary. `install` defaults to `keep` on a physical iPhone: `clear-data`/`fresh` there are uninstall + reinstall (devicectl cannot clear an app's data), which resets the developer-profile trust each run, so set them only when you want a reinstall. A stale agent-device daemon of this project (other runner signing) is restarted automatically by `perfkit-cli run`.

**Doctor.** `perfkit-cli doctor [--device <id|name>]` also runs the lab checks on iOS: the SDK is installed with lab mode, the build carries the `PERFKIT_LAB` flag (from `perfkit-cli build ios`), and a sink answers on this Mac's network address. Whether the phone itself reaches it is only proven during a run.

**Real iPhone: the UI runner.** e2e drives the phone through agent-device's XCUITest runner, an app it builds and installs on the iPhone. iOS only installs an app signed by a team that owns its bundle id, and agent-device's default (`com.callstack.agentdevice.runner`) belongs to Callstack's team, so the runner has to be signed with yours. Simulators don't check signing and need none of this. When the configured iOS device is a connected iPhone, `perfkit-cli run` sets the two variables below for the e2e run, unless you set them yourself:

| Variable | When unset, perfkit-cli uses |
| --- | --- |
| `AGENT_DEVICE_IOS_TEAM_ID` | the team that signed the built app (`codesign -dv`), else `DEVELOPMENT_TEAM` in `ios/*.xcodeproj` |
| `AGENT_DEVICE_IOS_BUNDLE_ID` | a runner already installed on the phone (a bundle id ending in `agentdevice.runner`, found with `devicectl device info apps`), else `com.perfkit.runner.<team>` |

It prints a short note with the team and runner id it picked, one line for the override variables, and the 3-app warning only when a runner has to be added. Reusing an installed runner matters because a free developer team allows only 3 apps per device: when none is installed, perfkit-cli warns that it will add one. If the install still fails with that limit (`MIInstallerErrorDomain 13`), the run ends with a message to delete an old runner or free-profile app from the phone. With no team found, it stops before e2e starts and says how to fix it: build for the phone first (`perfkit-cli build ios --device <iPhone>`) or set `AGENT_DEVICE_IOS_TEAM_ID`. A running agent-device daemon keeps the environment it started with, so if one is running with other signing, `perfkit-cli run` stops and prints the command to stop it (`npx agent-device daemon stop --state-dir <perfkit-cli's state dir>`, which ends its open sessions). For manual signing, also set `AGENT_DEVICE_IOS_PROVISIONING_PROFILE` (and optionally `AGENT_DEVICE_IOS_SIGNING_IDENTITY`), which agent-device passes to xcodebuild.

**Override (optional).** `perf.config.ts` at the project root (not in `e2e.config.ts`: the e2e runner rejects unknown top-level keys) replaces the worked-out command for a platform; `perfkit-cli init` does not write it. A project with neither `expo` nor `react-native` and no override fails and prints this example:

```ts
import type { PerfConfig } from 'perfkit-cli';

export default {
  build: {
    ios: 'npx react-native run-ios --mode Release',            // string: run through the shell
    android: { command: ['./gradlew', 'installRelease'], cwd: 'android', env: { FOO: '1' } }, // argv: spawned directly
    // cwd, env: defaults for both platforms; cwd is relative to the project root
  },
} satisfies PerfConfig;
```

Extra CLI args are appended (shell-quoted for string commands). `--device` only matters to the worked-out iOS command; a custom command decides itself what a device build means. A configured command replaces the worked-out one.

#### Env contract

The command always runs with these variables; your build must turn them into the app's mocking flag. They are defined once in `build.ts` (`BUILD_ENV`, exported from `perfkit-cli`), and are the same for Expo and bare React Native. Precedence: `process.env` < config `env` < the contract.

| Variable | Value |
| --- | --- |
| `PERF_MOCKING` | `1` |

#### Turning the env into the app flag: `perfkit-cli/babel`

`xcodebuild`/Gradle do not forward env to JS, and Metro inlines nothing in bare React Native (Expo inlines only `EXPO_PUBLIC_*`), so the flag must be compiled into the bundle. `perfkit-cli/babel` is a small Babel plugin that replaces `process.env.PERF_*` with the value the build started with, as a string literal, in Expo (`babel-preset-expo`) and bare React Native alike. `perfkit-cli init` adds it:

```js
// babel.config.js
module.exports = {
  presets: ['module:@react-native/babel-preset'], // or 'babel-preset-expo'
  plugins: ['perfkit-cli/babel'],
};
```

```ts
// src/api/mocking/index.ts
if (process.env.PERF_MOCKING === '1') {
  const { startPerfMocking } = require('perfkit-cli/native') as typeof import('perfkit-cli/native');
  // performance/generated/__bundle__.js is written by `perfkit-cli build` and gitignored (derived from the committed fixtures)
  startPerfMocking({
    origins: { default: API_BASE }, // one entry per host the app calls: { default, auth: AUTH_BASE, ... }
    bundle: require('../../../performance/generated/__bundle__'),
  });
}
```

Keep `require()` inside the guard. Without the variable set (a normal build) the plugin inlines `undefined`, the guard is dead code and the interceptor and the mock bundle are dropped from the bundle.

**Metro cache.** Metro's transform cache (`<tmpdir>/metro-cache`) is keyed by file content, not env values, so a perf bundle could be served to the next normal build. `perfkit-cli build` empties that directory before and after the build, so a normal build after a perf build has mocking off (and the reverse). The next build re-transforms from scratch, which is slower once.

*Alternative: `react-native-config`.* Reads `.env` at native build time and exposes `Config.X`. Have the build command write it: `ios: 'printf "PERF_MOCKING=1\\n" > .env.perf && ENVFILE=.env.perf npx react-native run-ios --mode Release'`, then `import Config from 'react-native-config'` and guard on `Config.PERF_MOCKING === '1'`. `Config` is not a bundle-time constant, so the interceptor module stays in a normal bundle (inert unless the flag is set). Prefer the Babel plugin if the interceptor must be absent from the normal bundle.

## Troubleshooting a first run

A first run on a device can stop at prompts only you can accept. On a TTY perfkit-cli prints what to accept and waits (up to 5 min; Enter stops waiting); in CI it fails with the same text.

| Prompt | What it looks like from the Mac | What to do |
| --- | --- | --- |
| iPhone: untrusted developer (runner or app) | the launch/install step fails with a "not trusted" / "invalid signature" error; perfkit-cli adds the fix | Settings → General → VPN & Device Management → trust the developer |
| iPhone: UI automation / Developer Mode | the runner step fails or times out; hint added when the text says so | Settings → Privacy & Security → Developer Mode; Settings → Developer → Enable UI Automation |
| iPhone: Local Network for the app | **not detectable**: the app starts but nothing reaches the sink (indistinguishable from other causes) | Allow the prompt, or Settings → Privacy & Security → Local Network → the app |
| Android: USB debugging, install via USB, app permissions | `adb devices` shows `unauthorized`; installs fail | accept on the phone |

`no lab samples arrived` lists the likely causes in order: the app never calls `PerformanceAnalytics.init(...)` (from `margelo-analytics-sdk`, once in the entry file); Local Network denied or pending (iOS); the app was not built with `perfkit-cli build`; adb reverse / `adb devices` (Android). `perfkit-cli doctor` checks that some app source calls `PerformanceAnalytics.init(`.

## Reports

After a run the e2e reporter `perfReporter()` prints a short summary per perf test and a link to **`performance/reports/index.html`**. Per test it also writes `<title>.json` and a combined `report.md` in `performance/reports/`, which is git-ignored (`*`). The report records, per iteration, the run/reset/ready outcome, which `agent.act` steps hit the replay cache or called the model. There are no mock request counts: the app reads the bundle in memory and nothing reports back.

`index.html` and `report.md` state each metric's unit and definition once (a legend at the top; tooltips on the metric names and column headers in the HTML). Each measure is one table of p50/p95 with its budget verdicts beside the values.

**Comparing runs.** Every `perfkit-cli run` keeps its own `<test>-<timestamp>.json`. Under each test, `index.html` has a **Compare** picker listing the earlier runs of that test (file name, time, device), with the newest earlier run on the same platform preselected: per metric, p50 and p95 now, before and the delta (green better, red worse; all metrics are lower-is-better; another platform or device is flagged). It is a static page, no server: every choice's table is already in the file. `report.md` ends each test with the same table for the latest run against the previous one. To rebuild both files from the JSON already in `performance/reports/` without running anything: `node -e "import('perfkit-cli/dist/report.js').then(m=>m.writeReportFiles('performance/reports'))"`.

## Comparing against a base (`perfkit-cli compare`)

A budget says "this screen must stay under X". `compare` answers the question a change raises: **did this branch make the screen slower than the base?** It builds the base commit and your working tree, runs both on one device alternately, and gives a verdict per metric. Run it before merging a change that touches a measured screen; agents run it too (see [Agent skill](#agent-skill)).

```bash
npx perfkit-cli build ios            # once: mock fixtures current, perf Release build installed
npx perfkit-cli compare ios          # base = where HEAD left main, head = the working tree as it is
npx perfkit-cli compare ios posts --base v1.4.0 --alternations 6 --json
npx perfkit-cli compare ios --alternations 6      # fixed count instead of the default auto (3 to 10 pairs)
```

```
╭────────────────────────────────────────────────╮
│ perfkit-cli compare                            │
│ base     main @ 3f9c2a1b4                      │
│ head     feat/posts @ 8d70e65aa + uncommitted  │
│ device   iPhone 17 Pro (ios)                   │
│ launches 4 per side, interleaved (ABAB)        │
╰────────────────────────────────────────────────╯
✓ base dependencies: cloned
✓ head build  1m34s  performance/reports/compare/2026-12-01T12-20-13/build-head.log
○ base build cached  same commit and contracts; --rebuild to redo it
[1/8] base #1 ✓ 34s  10 iterations measured
...
────────────────────────────────────────────────────────────────────────
verdict     metric       base p50  head p50   Δ p50     95% range  p95 Δ
────────────────────────────────────────────────────────────────────────
posts screen, 100 posts › open-posts
────────────────────────────────────────────────────────────────────────
REGRESSION  fullDisplay    638 ms    745 ms  +16.8%  +9.1…+25.3%  +15.5%
same        cpu            21.3 %    21.8 %   +2.3%     -6…+9.8%   +3.4%
────────────────────────────────────────────────────────────────────────

1 regression · 0 unclear · 0 improved · 1 same  (40/40 measured iterations)
1 regression → exit 1
summary: performance/reports/compare/2026-12-01T12-20-13/compare.json
```

Rows are grouped by test (long titles end in `…` so nothing wraps at 100 columns; `95% range` is the 95% confidence interval of Δ p50); the verdict is coloured (REGRESSION red, improved green, unclear yellow, same dim) and colours are off when stdout is not a TTY, with `NO_COLOR`, or with `--json`.

Exit code **0** = no regression, **1** = at least one metric regressed or a test fails on the head build only, **2** = could not compare (bad flag, build/device failure, or no test could run on both builds). `--json` prints only the JSON summary on stdout (progress goes to stderr); the same file is always saved under `performance/reports/compare/<stamp>/` with the logs of every build and launch.

| Flag | Default | Meaning |
| --- | --- | --- |
| `ios\|android` | the only platform of `e2e.config.ts` | the platform to measure |
| `[test filters...]` | every contract | contract file names or title substrings, as in `perfkit-cli build` |
| `--base <ref>` | merge-base of `HEAD` and `main` (`origin/main`, `master` as fallbacks) | any branch, tag or commit |
| `--alternations <n\|auto>` | `auto` | `auto` runs 3 to 10 pairs and stops once the verdicts are decided, see [Adaptive mode](#adaptive-mode---alternations-auto). A count (min 3) runs exactly that many launches per side: predictable time, but more `unclear` on noisy metrics |
| `--threshold <pct>` | 5 | a metric regresses when its p50 is more than this % worse **and** the change is significant |
| `--device <device>` | the e2e target's device | simulator, emulator or phone (name, UDID, adb serial or AVD name); it must be running |
| `--base-app <path>` / `--head-app <path>` | | compare two finished builds instead of building, see [Comparing two built apps](#comparing-two-built-apps) |
| `--rebuild` / `--cleanup` | | rebuild the cached base even if its commit and contracts are unchanged / remove the base worktree and cache afterwards |

### Comparing two built apps

```bash
npx perfkit-cli compare --base-app out/base.apk --head-app out/head.apk --device <serial>
```

Compares two finished builds: nothing is built, and it needs no git repository, so it can run on a machine that only has the apps and the tests (a device farm host, for example). Each path is an `.apk`, a directory with the split `.apk` files, or an iOS `.app`; the platform comes from the file. Everything after the builds (launch order, statistics, reports, exit codes) is the same.

- **Both apps must come from `perfkit-cli build` with this project's contracts.** The mocks are compiled into the app, so the project's build record (`.perf/build-manifest.json`) must be there and match the contracts; compare exits 2 and says so when it does not.
- **Both must be signed with the same key**, because they are installed over each other. They must have the app id of the e2e target: after every install compare checks that this id on the device is exactly the given build, so it cannot measure another app by mistake.
- `--base`, `--rebuild` and `--cleanup` are about builds made from git and are refused here.
- In `compare.json`, `base` and `head` have `app: true`, `ref` is the path you gave and `sha` the SHA-256 of the app's contents. The same app on both sides is allowed (it shows how much noise the setup has) and is said in the warnings.

### Comparing on another machine (`perfkit-cli pack`)

```bash
npx perfkit-cli pack --base origin/main     # builds both apps; no phone has to be connected
```

Writes what a machine without your source needs to run the comparison on an Android phone, in `.perf/pack/`:

| File | What it is |
| --- | --- |
| `app.apk` | the changed app, which a device farm wants to install itself |
| `tests.zip` | both apps, the contracts with what they import, their mock data, and a `package.json` with a lockfile |
| `pack.json` | what was packed: both commits and the titles of the tests |

On the other machine, unpack `tests.zip` and run `npm ci` and `npm start -- --device <serial> --out <dir>`. It is the same compare with the same exit codes; `<dir>/result.json` has the outcome (with the compare's summary, or the error; when no test could run on both builds, `tests` says why for each) and the reports are next to it. `--base-app` with `--head-app` packs two finished builds, and `--smoke` packs only the last build, to check that every metric comes back.

To follow a compare while it runs, set `PERFKIT_PROGRESS_URL` (and `PERFKIT_PROGRESS_TOKEN`, sent as a bearer token) for `npm start` or `perfkit-cli compare`. Each change POSTs the whole state as JSON: `seq` (counts up, so a late request is stale), `phase` (`starting`, then `testing`), `launch` (`side`, `n`, `of` launches per build or null in auto mode, `retry`), `running` (the full titles running now, in the order they started: more than one with `workers` above 1) and `tests` (per title, the `base` and `head` launches that measured it, and `status` once it runs no more). It is best effort: requests are given up after 3 s, one at a time, and failures never touch the compare.

A contract may import other files of the project and packages from npm, and they are packed with it. One that imports a package of your own repository cannot run elsewhere; pack says which file does. Android only for now.

The Callstack platform runs these packages on real phones: `npx @callstack/cli regression run`, or its GitHub Action.

### HTML report

`compare` also writes a self-contained `index.html` next to `compare.json` (same styling as the `run` report, no external assets, works from `file://`) and prints its path after the totals. It has the header (refs, device, alternations, `decided at` pairs, threshold), a verdict table per test, per test a **p50 per launch** table in the order the launches ran (base #1, head #1, base #2, …) so drift between launches is visible, and links to each launch's own run report (`base-1/index.html`, …). `compare show --format html` rewrites it from `compare.json` and prints the path; `compare.json` carries the per-launch values (`measures[].metrics[].launches`) and the launch list (`launches`) for it.

### Showing a saved result (`compare show`)

```bash
npx perfkit-cli compare show                         # the latest compare.json, as the terminal table
npx perfkit-cli compare show --format md             # Markdown: paste it into a chat or a pull request comment
npx perfkit-cli compare show path/to/compare.json    # a file or its directory
npx perfkit-cli compare show --format html           # rewrite index.html next to compare.json, print its path
```

No build, no device. `--format text` (default) is exactly what `compare` printed; `--format html` rewrites `index.html`; `--format md` is a short header (base and head refs, device, launches, `decided at N` per metric in auto mode), one table per test with the terminal's columns and verdict markers (🔴 REGRESSION, 🟡 unclear, 🟢 improved, ⚪ same, ℹ️ info for `hitch`), the totals line and what the exit code means. The exit code is the saved verdict's: 0 no regression, 1 regression, 2 when there is no compare.json to show. **Agents:** after `compare`, run `compare show --format md`, paste it unedited, then add one or two lines of your own: for a regression the likely cause in the diff, for `unclear` that more `--alternations` would settle it.

`perf.config.ts` can set the defaults: `compare: { base: 'main', alternations: { min: 3, max: 10 }, waitFor: ['fullDisplay', 'cpu'], threshold: 5 }`, or a fixed count such as `alternations: 4`.

`perf.runs(n)` and budgets do not apply in compare: `--alternations` sets the launches per side (each is a `--runs 1` launch), the iterations per launch come from the test, and a note on stderr names every test whose `perf.runs` is ignored.

**How it works**

1. **Head** is your working tree, built as it is with `perfkit-cli build` (uncommitted changes included).
2. **Base** is a `git worktree` of the base commit under `~/.perfkit/compare/`. Your `performance/` directory (contracts and fixtures) and `perf.config.ts` / `e2e.config.ts` are copied into it, so the base app bundles the same mocks and runs the same contracts even when the base predates them. Dependencies come from the head's `node_modules` (copy-on-write clone) when manifests and lockfile are identical, else from a lockfile install. The base must already have the perfkit wiring (`perfkit-cli` in the app's `package.json`, the mocking wiring in the app); compare exits 2 and says so when it does not. The worktree and its build are kept between compares (a second compare skips the base build); `--cleanup` removes them.
3. **Both builds share a bundle id**, so only one can be installed. Each build is captured once, right after its `perfkit-cli build` (the installed `.app` / apk). Before every launch the CLI re-installs the captured binary **in place** (seconds, no rebuild; the app's data is kept, so what `perf.environment({ install })` does to app data per run is unchanged). A physical iPhone's app cannot be read back from the device, so there the `.app` is taken from Xcode's DerivedData.
4. **Launches alternate** base, head, base, head, … (ABAB) so thermal and background drift hits both sides equally. Each launch is an ordinary `perfkit-cli run --runs 1` (fresh app launch, warmup + measured iterations, device state and `perf.environment` as always) writing its own reports. Failing budgets do not stop a compare.
5. **Each test counts on its own, and only when complete.** A test fails in a launch when it has no report, ended with an error, was cut short, or measured nothing; the other tests of that launch keep their results. Only the failed tests run once more (`base-2-retry-1`), and the result always says so: a warning names the attempt and the reason, and `compare.json` lists it in `failedLaunches`. A test that fails the retry too has failed that launch, which is left out. One failed launch decides nothing, since a device or harness can fail any launch of either build: the test keeps running and is compared on the launches it measured in. A test is decided, runs no more, and none of its numbers count, when:
   - **fails on head only**: the head build failed it in at least two launches and in more than half of its head launches. That fails the compare (exit 1) like a regression: the change broke the test.
   - **could not run**: the base build failed it the same way, or both builds failed it in the same pair. There is nothing to compare it with, so it does not fail the compare, but it is always listed with its error.

   When the planned launches are over and one more failed launch would decide a test, compare runs that one launch of that build to settle it. Its numbers are not compared, so the launches stay paired.

   `compare.json` has every test in `tests`, with its `status` (`compared`, `failed-on-head` or `could-not-run`) and, when not compared, the error and log of each launch it failed in. Compare exits 2 only when every test could not run. Each test starts from a fresh app launch, so a test that failed never leaves the next one on the wrong screen. A build whose tests keep failing may itself be the problem, so read those warnings.

**Statistics.** Per metric, p50 and p95 of each side pool all measured iterations of all its launches (like `crossRun.pooled` in a report); the delta is the same number the HTML report shows against an earlier run. Iterations of one launch share warm state, so a plain test over all iterations would overstate the evidence. Significance is a **hierarchical bootstrap**: 2000 resamples that draw launches with replacement, then iterations inside each drawn launch, giving a 95% interval of the relative change of the percentile (seeded, so the same samples always give the same verdict). A metric is:

- **REGRESSION** when its p50 is worse by more than `--threshold` percent, by at least a unit floor (`initialDisplay`/`fullDisplay` 10 ms, `cpu` 1 pp, `memory` 1 MB, `jank` 0.5 pp, `hitch` 1 ms/s), and the whole interval is on the worse side of zero;
- **improved** when the same holds in the better direction;
- **same** only when it is **proven**: the whole interval is inside ±`--threshold` percent (for a change under the metric's unit floor, inside ±the floor). A small point change with a wide interval is not `same`;
- **unclear** otherwise: a big change whose interval includes zero, or a small one whose interval is too wide to call it the same (noisy: re-run with more `--alternations`, or use `--alternations auto`); this does not fail the compare;
- **info** for `hitch`: measured and shown (numbers, Δ, range) but never judged, never counted as a regression and never part of the adaptive stop check (it is too unstable on a device to gate on). The set is `INFORMATIONAL_METRICS` in `src/compare-settings.ts`; the footer says so, and `compare.json` has `verdict: "informational"` for it.

The verdict is decided on p50; p95 is shown beside it. Warnings (a different device, battery saver, thermal status or CPU caps between launches, a measure only one build ran) come from the same checks as the report's warnings. A metric that only some launches reported is named too, with the launches that lack it.

### Adaptive mode (`--alternations auto`)

This is the default. A fixed count is predictable for CI but wastes launches on a clear result and still ends `unclear` on a real change that needed more. Auto (`--alternations auto`, `compare: { alternations: 'auto' }` or `{ min, max }`; defaults **3 and 10**) runs `min` pairs, then looks after each further pair and stops when every metric it waits for is **decided**, or at `max`.

- A metric is **decided** when it is a `REGRESSION` or `improved` (the interval is on one side of 0, as in fixed mode), or **proven same**: the whole interval is inside ±`--threshold` percent (for a change under the metric's unit floor, inside ±the floor). Anything else is still open.
- **Peeking guard.** Looks before `max` use a 99.5% interval; the look at `max` uses 95%. What is still open at `max` gets the ordinary fixed-mode verdict at 95% (`unclear`, or a `same` that is proven at 95%). The 3-pair minimum always runs (with 2 launches the bootstrap can only draw 3 combinations per side).
- **Decided metrics lock.** The pair that decides a metric fixes its verdict; the table shows `(decided at N)`. Later pairs still run for the open metrics, and their data for a locked metric is saved in `compare.json` (`latest`) but never changes its verdict, so a verdict cannot flip and each metric is its own early-stopping test.
- **`compare.waitFor`** (`['fullDisplay', 'cpu']`, default every judged metric) lists the metrics the stop check waits for, so a noisy metric such as `jank` does not force every run to `max`. `hitch` is informational and cannot be listed. The others are still reported (and lock if they get decided).
- Progress lines show `decided 3/4` after each pair; the footer and `compare.json` (`alternations` = pairs run, `adaptive.stop`) record `all decided` or `max reached`. Ranges in the table are 99.5% when decided early, 95% otherwise (`ci` confidence is per metric in the JSON).

Fixed mode (a plain number) uses the same rules, at 95%, without early stopping.

```
[ 5/…] base #3 ✓ 34s  10 iterations measured
[ 6/…] head #3 ✓ 34s  10 iterations measured · decided 3/4
[ 7/…] base #4 ✓ 33s  10 iterations measured
[ 8/…] head #4 ✓ 34s  10 iterations measured · decided 4/4
...
verdict     metric       base p50  head p50   Δ p50     range  p95 Δ  decided
REGRESSION  fullDisplay    638 ms    745 ms  +16.8%  +9.1…+25.3%  +15.5%  (decided at 3)
same        cpu            21.3 %    21.8 %   +2.3%   -2.1…+4.2%   +3.4%  (decided at 4)
4 pairs run (min 3, max 10) · stopped: all decided · ranges are 99.5% when decided early, 95% at max
```

Simulator and emulator numbers are for catching gross regressions; they are noisy in absolute terms. Confirm a borderline result on a physical device.

## Run history

Each `perfkit-cli run` also records a compact entry (status and device conditions) in `performance/reports/history/<test>--<platform>/<stamp>.json`, git-ignored with the rest of `performance/reports/`. The newest run is compared with the previous run of the same test on the same platform (so a run on another device is compared too): if the device, battery saver, thermal status or CPU caps changed, the CLI summary, `index.html` and `report.md` show a "conditions changed since the previous run" warning. The newest 10 runs per test+platform are kept; set `PERFKIT_HISTORY_KEEP=<n>` to change that (`0` turns history off). `perfkit-cli history clear [test filter]` deletes it.

## Security

Fixture generators are JavaScript written by a model, so they run in a separate Node child process (`dist/sandbox-worker.mjs`, shipped in the package) started with `--permission` (no fs, child-process, worker, addon or wasi access beyond the worker file), `--disallow-code-generation-from-strings`, a heap cap, an empty environment, a wall-clock timeout (10 s, SIGKILL) and an output cap. The source is also rejected up front if it mentions `require`, `import`, `process`, `globalThis`, `eval`, `Function`, `constructor`, `__proto__`, `fetch` or `child_process` (best effort, not the security boundary).

**Residual risk:** Node has no network permission before v25, so on Node < 25 a hypothetical escape from the generator's `vm` context could still open sockets. Run `perfkit-cli mocks` on a machine and network you trust accordingly, and review `generator` in new fixtures before committing them.

## Display metrics (initialDisplay, fullDisplay)

Both are read from events the app reports, never generated. In a lab build (`perfkit-cli build ios`) the SDK streams these on the device clock, buffered during the window like CPU/RAM samples (no I/O inside it): `app.launchStart` and `app.fcp` (SDK-owned), `app.navigation.route-change` (the SDK's React Navigation integration, at the moment the route changes), and every `performance.mark` / `performance.measure` the app makes. The test names the ones that end a display:

```ts
perf.display({ initial: 'posts.fcp', full: 'posts.lcp' });
```

```tsx
// in the screen: report each first draw with the SDK's MeasurementView
<MeasurementView onFirstDrawnFinished={({ uptimeMs }) => performance.measure('posts.lcp', { start: openedAt, end: uptimeMs })} />
```

- **Cold launch** (the `run` restarts the app, so `app.launchStart` falls in the window): durations run from `app.launchStart`; `initialDisplay` defaults to `app.fcp`.
- **In-app navigation**: durations run from the route-change mark inside the window. That mark is stamped on the device when the navigation starts, so it carries no clock error and excludes the harness's tap dispatch (the host's `t0` is taken before the tap is sent and the tap takes tens to hundreds of ms to arrive, which is not app time). Without that mark (no navigation integration), each measure reports its own duration.
- Every duration is a difference of two device timestamps; the host clock map only decides which iteration an event belongs to (±10 ms slack before `t0`, 1.5 s grace after `t1` for the JS side to report the draw).
- A declared event that never fired gives `n/a`, with a note in the report naming it. An app whose SDK predates lab events gets the same `n/a` plus a rebuild hint.

## Android device state (in-app) and what stays on adb

Ticket 4.4. The app (lab mode) reports the device state on a `snapshot` command between windows, and `thermal` on every batch; a change of `PowerManager`'s thermal status is an `app.thermal` event in the iteration it fell in. `deviceMeta.state`, `thermal`, `cooldown`, `report.md`, `index.html` and the history show the same fields as iOS, with Android names (`none`, `light`, `moderate`, `severe`, `critical`, `emergency`, `shutdown`).

| Reading or option | Where | Why |
|---|---|---|
| thermal status, change events | **in-app** (`PowerManager.currentThermalStatus` + status listener, API 29+) | the listener gives exact change times; below API 29 the status falls back to `dumpsys` and no events or cooldown |
| battery level and state | **in-app** (`ACTION_BATTERY_CHANGED`) | replaces `dumpsys battery` |
| battery saver (read) | **in-app** (`isPowerSaveMode`) | replaces `settings get global low_power`; *setting* it stays adb (`lowPower: 'off'`) |
| brightness, animator scale (reduce motion) | **in-app** (`Settings`) | read only |
| free and total memory | **in-app** (`ActivityManager.MemoryInfo`) | replaces `/proc/meminfo`; system-wide here, iOS reports what the app may still allocate |
| display refresh rate (max fps) | **in-app** (`Display.supportedModes`) | a device constant for the profile |
| network path | **in-app** (`ConnectivityManager`, needs `ACCESS_NETWORK_STATE`, which `perf.init.gradle` adds to lab builds' merged manifest if missing (the SDK manifest no longer declares it; WorkManager's own declaration still merges into every app); without it the network reads as unavailable) | read only; setting wifi, data and airplane stays adb |
| keep screen on | **adb** (`stay_on_while_plugged_in`) | `FLAG_KEEP_SCREEN_ON` needs the foreground Activity, which the SDK does not hold; adb also restores the old value |
| wifi, mobile data, airplane, power saver, Do Not Disturb (set) | **adb** | an app cannot change them |
| skin, battery and AP temperatures | **adb** (`dumpsys thermalservice`) | not exposed to apps (`getThermalHeadroom` is a forecast, not °C, and has no iOS counterpart, so it is not recorded) |
| CPU frequency caps | **adb** (sysfs) | not readable by an app |

Removed adb reads: `dumpsys battery`, `settings get global low_power` and `/proc/meminfo` for the state and profile. `perf.environment({ cooldown })` is the same as on iOS: one wait per run before its measured loop, never between iterations, a warning on timeout or a failure under `enforce: 'fail'`. Android `cooldown` is supported (in-app, API 29+); see [what perf.environment does per target](#what-perfenvironment-does-per-target).

## What `perf.environment` does per target

`perf.environment({...})` declares **the state the device must be in**, not settings to apply. For each option and target perfkit-cli does the strongest thing it can:

- **set**: perfkit-cli (adb or devicectl from the Mac) or the app changes it, then reads it back. Android restores it after the run.
- **check**: neither can change it; the app reads it back, and a mismatch is a warning, or a failure under `enforce: 'fail'`.
- **checklist**: not changeable and not readable; the plan prints the manual step. Never a failure.
- **unsupported**: the target has no such thing (e.g. every option on an iOS simulator). A warning that counts toward `enforce`, so it fails under `enforce: 'fail'` (the default with `CI`). It is listed, never dropped.

<!-- env-capabilities:start (generated: node scripts/sync-env-docs.ts) -->
| Option | Android device | Android emulator | iPhone | iOS simulator |
|---|---|---|---|---|
| `network: 'online'` | set (adb) | set (adb) | check (app) | unsupported |
| `network: 'offline'` | set (adb) | set (adb) | checklist | unsupported |
| `network: 'airplane'` | set (adb) | set (adb) | checklist | unsupported |
| `lowPower` | set (adb) | set (adb) | check (app) | unsupported |
| `screen` | set (adb) | set (adb) | set (app) | unsupported |
| `doNotDisturb: true` | set (adb) | set (adb) | checklist | unsupported |
| `doNotDisturb: false` | set (adb) | set (adb) | checklist | unsupported |
| `cooldown` | set (app) | set (app) | set (app) | unsupported |
| `otherApps` | set (adb) | set (adb) | set (devicectl) | unsupported |
| `install: 'keep'` | set | set | set | set |
| `install: 'clear-data'` | set (adb) | set (adb) | set (devicectl) | unsupported |
| `install: 'fresh'` | set (adb) | set (adb) | set (devicectl) | unsupported |
<!-- env-capabilities:end -->

(`adb`, `devicectl` and `app` show who does it. TSDoc on every `EnvironmentConfig` option shows the same per target.) `install` defaults to `clear-data` on Android and `keep` on an iPhone; `apk`, `app` and `enforce` are parameters, not state.

**See it before running**: `perfkit-cli env plan performance/home.perf.ts --platform ios --target device` prints one aligned row per declared option (setting, value, status, short note), from the same table, and runs nothing (`--target` is `device` (default), `simulator` or `emulator`):

```
Environment (iPhone)
  network   online  check  Wi-Fi and mobile data on
  lowPower  off     check  battery saver off
```

The same plan is printed at the start of every run. **In the report** (`report.md`, `index.html`, the JSON `deviceMeta.environment` and the history) each option has one outcome: `set`, `already set`, `set failed`, `checked ok`, `checked failed`, `checklist`, `unsupported` or `skipped` (a set or check that never ran, such as the app sending no state). Runs recorded before this carry `status` (`applied`, `already-set`, `failed`, `skipped`) and still render.

## iOS device state and in-app environment

On an iPhone (and the simulator, for the state) the app reports its own device state through the lab stream. Nothing is read from the Mac and nothing is sent while a measurement window is open: perfkit-cli asks for a snapshot between windows (a `snapshot` command on the control channel) and the app answers with `thermalState`, Low Power Mode, battery level and state (monitoring is on only for the read), brightness, `os_proc_available_memory`, physical memory, the screen's max fps, the network path (`NWPathMonitor`), Reduce Motion and the idle-timer state. The thermal state also rides every batch, and a change of it is an `app.thermal` event (not a per-tick reading). Per-tick battery sampling stays off.

- **State before and after** each run fills `deviceMeta.state` (so `reportWarnings` and `compareWarnings` work as on Android: thermal not nominal or changed, Low Power Mode on, a different device or thermal state than the previous run). *Before* is read right before the first measured loop (after any cooldown); *after* when the run ends. Temperatures and CPU caps have no iOS reading and say so.
- **`perf.environment({ screen: 'awake' })`**: perfkit-cli launches the app with `-PERFKIT_LAB_SCREEN_AWAKE 1`, the app sets `isIdleTimerDisabled`, and the run reads it back: the report shows `screen` as applied, or failed (honoring `enforce` and the per-platform form `{ screen: { ios: 'awake' } }`). Without the option the app leaves its idle timer alone. The app clears it when it exits.
- **Checked, not printed**: `lowPower: 'off'` and `network: 'online'` are read back in the app, with the same warn/fail `enforce` rule (neither can be set from the app or the Mac). `network: 'offline' | 'airplane'` and `doNotDisturb` stay on the printed checklist: the lab stream needs the network, and an app cannot read Focus without a user prompt.
- **`perf.environment({ cooldown: { timeoutMs } })`** (opt-in, default `timeoutMs` 120000; iOS devices and Android): before each run's measured loop (every run of `perf.runs(n)` / `--runs n`, so 3 runs wait up to 3 times, each skipped when the phone is already nominal) perfkit-cli polls the app's thermal state until it reads `nominal`. It never waits between iterations. On timeout it measures anyway with a report warning (starting thermal state, state when measuring began), or fails the test under `enforce: 'fail'`. Without the option nothing waits and the thermal state is still recorded. A phone warm from a build or a previous test throttles CPU/GPU, which skews the iterations. On Android the same wait reads `PowerManager`'s thermal status (API 29+) and waits for `none`; on an older device it cannot read it, so it warns and does not wait.
- **In the report** (`report.md`, `index.html`, the JSON `deviceMeta` of each run, and the run history): the state before/after on the device line and as a full block (`deviceMeta.state`), each run's cooldown (state when waiting started, time waited, state when measuring began, outcome: `deviceMeta.cooldown`), thermal changes with the iteration they fell in and the worst state reached (`deviceMeta.thermal`), and the outcome of every environment option (`deviceMeta.environment`).

## Limitations

- **`initialDisplay`/`fullDisplay` need the app to report the paint events** (below), on both platforms; an app that does not gets `n/a` and its budgets are skipped. On Android the SDK's `app.fcp` is the first draw of the root view after the launch; `app.launchStart` is the process start on a cold launch. CPU/memory/jank have the device and sampling limits at the top of this page. **Android jank/hitch** are the app's own `FrameMetrics` frames: a frame is late past its `DEADLINE` (API 31+) or the refresh-rate budget (older), and they exclude the first draw of a window; hitch is overrun, not presentation time, so the two platforms' numbers are alike but not identical. `quiet.ts` (the `dumpsys gfxinfo` wait for the screen to come to rest) stays: the frame events are buffered on the device during the window, so they cannot say when the animation ended before the window closes. Metrics need the app id (the e2e target's `app.bundleId`) and, on Android, a single adb device or a pinned serial.
- **Android frames and display, measured on a Samsung SM-S908E (ticket 4.3, battery saver on, posts open, 2 runs × 10 measured, pooled p50).** New path, 3 runs: jank 19.4 / 17.5 / 16.9 %, hitch 36.9 / 42.6 / 41.0 ms/s, initialDisplay 64.5 / 65.5 / 64.6 ms, fullDisplay 64.6 / 65.6 / 64.7 ms. The old Perfetto path on the same phone and screen, 3 runs: fps 18.7 / 19.0 / 19.3 (device-wide mean, bucketed per second, idle seconds included), so it could not tell a janky open from a slow one; jank/hitch can. CPU and memory did not move between the two (cpu p50 62.6 / 62.2 / 62.8 vs 61.9 / 61.1 / 62.0 %; memory 122-130 vs 119-126 MB, run-to-run spread), so dropping Perfetto removes its cost without a visible change. The display values follow the data: with 10 posts jank 5.6 %, hitch 23.6 ms/s, fullDisplay 63 ms; with 1000 posts jank 12.9 %, hitch 56.9 ms/s, fullDisplay 96 ms. On Android `initialDisplay` equals `fullDisplay` within 0.2 ms in the example: the spinner frame is never drawn on its own before the posts commit, so both measures end in the same frame; a screen that does draw a first frame earlier would show them apart.
- **Frames add nothing measurable to the Android sampler.** Same phone, idle Home screen (the app draws no frame, so `jank` is `n/a` and `hitch` 0), 3 runs each: idle CPU p50 with `app.frames` on 9.3 / 10.1 / 10.1 %, with the per-tick frame drain disabled in the build 9.8 / 10.2 / 9.9 % (run-to-run spread about 0.5 pp), and the in-app read cost per sample (`labObserver.sampleReadUs`) 0.65-0.72 ms in all of them. The `FrameMetrics` listener works on its own thread only when the app draws, and each tick takes one counter drain. The calibrated ceiling stays 1.0 pp at 100 ms.
- **iOS lab sampler interval and its cost.** The in-app sampler runs every 100 ms by default; `PERFKIT_LAB_INTERVAL_MS=<ms>` (at least 100) on the `perfkit-cli run` command changes it for that run (passed to the app as a launch argument, no rebuild), and the report's `observer:` line (JSON `labObserver`) records the interval, its calibrated cost and the window widening measured in that run. Measured on an iPhone 17 Pro Max (iOS 26.5, Release, 2 warmup + 10 measured; idle = Home screen, an 8 s `run` with no taps; posts = `posts.perf.ts`, 2 runs):

  | interval | idle CPU p50/p95 (%) | posts CPU p50/p95 (%) | posts memory p50 (MB) | window wider than `run`, posts p50/p95 (ms) |
  |---|---|---|---|---|
  | 100 ms | 0.2 / 0.4 | 36.7 / 36.9 | 77.4 | 68 / 173 |
  | 250 ms | 0.3 / 0.3 | 33.7 / 34.3 | 77.3 | 324 / 366 |
  | 500 ms | 0.4 / 0.7 * | 33.7 / 36.1 | 77.3 | 564 / 596 |
  | 1000 ms | 1.3 / 1.5 * | 32.8 / 36.9 | 74.3 | 1064 / 1095 |

  The sampler costs at most 0.2 pp of one core at 100 ms (the whole idle app measures 0.1-0.4 over three runs), under 1 % of the 37 % a posts open takes, so a slower interval buys nothing. It costs accuracy: CPU snaps out to the bracketing samples, so at 1000 ms the window is about a second wider than `run` and the busy `run` is diluted with idle time (posts CPU reads 4 pp lower than at 100 ms). \* Idle windows at 500 and 1000 ms snap out over the harness's own work after `run`, so those two figures are not the sampler's cost and are not in the calibration table. **Default stays 100 ms.** Only 100 and 250 ms have a calibrated cost in the report; other intervals show "cost not calibrated".
- **Android lab sampler: cost and parity with the old collector (ticket 4.2).** Android CPU/memory used to come from a `/proc` helper pushed to the device and run over adb; they now come from the in-app lab sampler (100 ms, the SDK's floor and default). Measured on a Samsung SM-S908E (Android 15, Release, battery saver on, `posts.perf.ts` = 2 runs x (2 warmup + 10 measured), p50 pooled; old = non-lab APK + the old helper, new = lab APK):

  | | old helper | lab sampler | delta |
  |---|---|---|---|
  | posts CPU p50 (%), 3 runs | 61.4 / 61.7 / 61.5 | 63.3 / 62.7 / 64.0 | +1.8 pp (mean 61.5 -> 63.3) |
  | posts memory p50 (MB), 3 runs | 101.3 / 101.3 / 96.1 | 121.5 / 124.8 / 128.1 | x1.25 (mean 99.6 -> 124.8, +25 MB) |
  | idle CPU p50/p95 (%) | 7.4 / 7.8 | 10.2 / 10.6 | +2.8 pp (a different harness, not the sampler: see below) |
  | idle memory p50 (MB) | 45.8 | 82.1 | +36 MB (`VmSwap`, not the sampler: see below) |
  | posts window wider than `run`, p50 (ms) | 708-779 | 769-792 | same (the frame-quiet wait dominates) |

  Memory differs by definition: the old value was anonymous RSS, the new one adds `VmSwap` (pages of the app swapped out to zram, which the old value hid). On the lab APK `/proc/self/status` read `RssAnon` 46 MB (the old 45.8) plus `VmSwap` 28.5 MB; the sampler's buffer and threads add about 3 MB at most (lab 100 ms 81-86 MB vs the same build at 2 s 82 MB). So a lower budget baseline (`memory` 79/87 in the example's comment) is not comparable; the example's memory budget already failed on this phone with the old collector (96-101 MB p50), it is a budget issue, not a regression, and it is not retuned here. CPU rises by about the sampler's cost.

  **Where the 2.8 pp went (investigated after 4.2).** It is not the sampler. Same lab APK on the same phone, idle Home screen, 8 s windows, 3 interleaved runs per variant, idle CPU p50: 100 ms sampler as in 4.2 = 9.8 / 9.7 / 9.4 %; the same build sampling every 2 s (a near-zero sampler) = 9.8 / 10.1 / 9.6 %. So the 100 ms sampler is within noise of no sampler (run-to-run spread about 0.5 pp; one earlier run read 4.7 %), and the 7.4 % of the old row was a different harness (the old adb helper). 4.2's "250 ms upload and long poll" explanation was wrong: windows are opened over the control channel, so nothing is uploaded inside one (a `close` flushes after it). What the sampler did cost was the reads: per call, measured in-app on the phone, reopening `/proc/self/stat` 90 µs and `/proc/self/status` 36 µs (about 1.3-1.7 ms per sample in the idle app, where the core is slow and cold). They are now `Process.getElapsedCpuTime()` (`clock_gettime(CLOCK_PROCESS_CPUTIME_ID)`, 1 µs, ms resolution instead of 10 ms ticks) and a kept-open `/proc/self/status` (4 µs): 0.5-0.7 ms per sample, and idle CPU p50 8.4 / 8.7 / 8.9 % (0.9 pp below the old reads; the dominant cost left is the idle app and the harness's own reads). The calibrated ceiling is 1.0 pp at 100 ms (the method's resolution, not a measured cost; iOS is 0.2). One device, battery saver on.
- **Observer cost is included in CPU.** The e2e runner reads the accessibility tree inside `run` (every 100 ms while it waits), and on Android perfkit-cli reads `dumpsys gfxinfo` every 50 ms while it waits for frames to stop. The app does both reads, so they count toward its CPU: about 1 percentage point of CPU and 2–3 MB of peak memory on an Android emulator, and much more per snapshot on an iPhone. See [docs/performance-metrics-arch.md](../../docs/performance-metrics-arch.md).
- **Bare React Native**: `perfkit-cli build` runs your configured command ([Building](#building)); the Expo default needs `expo`. The env-to-flag recipes are untested on a real bare project.
- The interceptor covers `fetch` and `XMLHttpRequest` (axios) for URLs under an `origins` entry or a literal origin in a contract. Native-code requests, `react-native-nitro-fetch`, WebSocket and other native modules are not mocked. Mocks ignore the query string and serve one body per route.
- Native code that reads the launch intent directly (`getIntent().getData()`) sees `perf://contract/<id>` on Android; JS `Linking` users don't. See [docs/mock-interception.md](../../docs/mock-interception.md).
- the target's `device` (from `e2e.config.ts`) is checked against the e2e agent-device session (falling back to booted simulators).

## API reference

### `perfkit-cli` (Node / the test harness)

| Export | Description |
| --- | --- |
| `perf(title, body)` | registers a perf contract as an e2e test; see [Writing a contract](#writing-a-contract). The `(title, options, body)` overload is `@deprecated` |
| `perf.mock` / `perf.iterations` / `perf.budget` / `perf.timeout` | scoped config calls, see [Scoped config](#scoped-config); throw inside a running test |
| `perf.describe(title, body)` | a scope for the tests inside |
| `mock.generate(type, { items, seed? })` | mock from a TS type in `src/`; returns a `MockSpec` |
| `mock.describe(description, { seed? })` | mock from a plain-words description; returns a `MockSpec` |
| `perfReporter()` | e2e `Reporter` that prints the perf summary and the report link; add to `reporters` |
| `type PerfOptions` | `@deprecated` options object: `{ data?, iterations?, budgets?, timeout? }` |
| `type PerfConfig` | optional `perf.config.ts` override: `{ build?: { ios, android, cwd?, env? } }` |
| `type Route` | `` `${'GET' \| 'POST' \| …} /${string}` `` |
| `type PerfBody` | `(ctx: PerfContext) => Promise<void>` |
| `type PerfContext` | `{ agent, screen, app, device, measure }`; `agent` records each step's cache outcome |
| `type Measure` | `(name, spec: MeasureSpec) => Promise<MeasureRecord>` |
| `type MeasureSpec` | `{ run, reset, ready?, iterations?, budgets? }` |
| `type MeasureRecord` | what `measure()` returns: `{ name, iterations, aggregate, budgets }` |
| `type Iterations` | `{ warmup: number; measured: number }` |
| `type Budgets` | `Partial<Record<'initialDisplay' \| 'fullDisplay' \| 'cpu' \| 'memory' \| 'jank' \| 'hitch', { p50?: number; p95?: number }>>` |
| `type MockSpec` | `{ kind: 'generate', type, options } \| { kind: 'describe', description, options }` |
| `type GenerateOptions` | `{ items: number; seed?: number }` |
| `type DescribeOptions` | `{ seed?: number }` |

### `perfkit-cli/native` (React Native / Hermes)

| Export | Description |
| --- | --- |
| `startPerfMocking(options)` | intercepts `fetch` and `XMLHttpRequest` for URLs under `options.origins` (or a literal origin used by a contract); returns `stop()` (with `ready`, `isReady()` and `contract()`), which restores the originals. Idempotent (a second call returns the first `stop`) |
| `type PerfMockingOptions` | `{ bundle, baseUrl? \| origins?, contractId?, label? }`. `bundle` is the file `perfkit-cli build` writes (`{ contracts: { [testId]: { [routeKey]: fixtureId } }, bodies: { [fixtureId]: '<JSON>' } }`); `contractId` overrides how the launch contract is read (tests); `label` prefixes console warnings |
| `type PerfMockRequest` | `{ method, origin, path, query, route, url }` |

The launch picks the active contract: iOS reads the launch argument `-PERF_CONTRACT <id>` (`Settings.get`), Android reads `perf://contract/<id>` (`Linking.getInitialURL()`, awaited before the first request); `perfkit-cli run` passes the test id on every (re)launch. On Android it then hides `perf://` URLs from the app's `Linking` (`getInitialURL()` resolves `null`, `url` events skip them). `app.open()`, `app.restart()` and `app.clearState()` in a test body keep the contract. With no id (app opened by hand), requests to a mocked origin fail with an error. A route outside the contract, an unknown id and any other http(s) origin are *unmocked requests*: by default they get `503` and one warning, so a perf run never reaches the real network; `perf.network({ unmocked: 'passthrough' })` sends them on instead. Both are recorded and flagged in the report when they touch a measured window. Non-http(s) URLs are untouched.

### `perfkit-cli` CLI

| Command | Description |
| --- | --- |
| `perfkit-cli init [--yes] [--dry-run] [flags]` | see [`perfkit-cli init`](#perfkit-cli-init) (`perfkit-cli init --help` lists the flags) |
| `perfkit-cli mocks [files...] [--grep <title>] [--prune]` | resolve fixtures, see [Fixtures and caching](#fixtures-and-caching) |
| `perfkit-cli run --target <name> [--device <device>] [files...] [e2e flags]` | `e2e run` on `performance/**/*.perf.ts`; files you pass replace that default, see [Running and building](#running-and-building) |
| `perfkit-cli build ios\|android [--device <device>\|--no-device] [--dry-run] [args...]` | perf Release build, keeps a copy of the app, see [Building](#building); `--no-device` installs it nowhere, for CI |
| `perfkit-cli pack [filters...] [--base <ref>] [--out <dir>]` | both builds and the tests as files, to compare on another machine, see [Comparing on another machine](#comparing-on-another-machine-perfkit-cli-pack) |
| `perfkit-cli compare show [path] [--format text\|md\|html]` | re-render a saved compare.json (default: the latest) as the terminal table, Markdown, or the HTML report; no build, no device; exit code = saved verdict |
| `perfkit-cli compare [ios\|android] [filters...] [--base <ref>] [--alternations <n\|auto>] [--threshold <pct>] [--device] [--json]` | base vs head on one device, a verdict per metric, exit 1 on regression; `--base-app <path> --head-app <path>` compares two finished builds, see [Comparing against a base](#comparing-against-a-base-perfkit-cli-compare) |
| `perfkit-cli budget capture [ios\|android] [filters...] [--runs <n>] [--headroom <pct>] [--device] [--replace-reference] [--dry-run]` | measure on one device, write `perf.budget` + `perf.device` into the contract, see [Capturing budgets](#capturing-budgets-perfkit-cli-budget-capture) |
| `perfkit-cli guide` | print the agent skill shipped with this version, see [Agent skill](#agent-skill) |

### Environment variables

| Variable | Used by | Meaning |
| --- | --- | --- |
| `PERF_MOCKING=1` | set by `perfkit-cli build`; inlined into the app (Expo natively, bare React Native through the Babel plugin) | switches the interceptor on in the wiring file |
| `AGENT_DEVICE_STATE_DIR` | every `perfkit-cli` command (set for you when unset) | agent-device's daemon and session dir; perfkit-cli uses `~/.perfkit/agent-device/<hash of the project root>` so its runs don't share `~/.agent-device` with other tools. Set it to override |
| `AGENT_DEVICE_IOS_TEAM_ID`, `AGENT_DEVICE_IOS_BUNDLE_ID` | `perfkit-cli run` on a real iPhone (set for you when unset) | sign agent-device's UI runner with your team, see "Real iPhone: the UI runner" under [Building](#building) |
