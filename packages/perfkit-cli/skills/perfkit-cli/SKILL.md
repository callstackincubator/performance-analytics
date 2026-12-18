---
name: perfkit-cli
description: Turn a plain-words performance request ("measure how long the user list takes to open with 900 users") into a perf() contract in performance/*.perf.ts, generate its mock fixtures, build the perf app, and run it with the e2e runner. Use when asked to measure, profile, benchmark, or budget a screen or interaction, to add mock data (a list of N items) for a performance test, or when a perf run fails. CPU, memory, jank/hitch and display times are measured on the device.
---

# perfkit-cli: performance contracts on top of e2e

A contract is an e2e-style test body wrapped in `perf()`. It reaches a starting point, then `measure()` repeats one interaction N times. Mock API data comes from `mock.generate` / `mock.describe`; the app serves it through an interceptor that exists only in the perf build. For e2e basics (`agent.act`, `screen`, locators, the replay cache) read the [e2e skill](../e2e/SKILL.md); this page does not repeat them.

**Measured on the device:** `cpu` (% of one core), `memory` (peak MB: anonymous RSS on Android, `phys_footprint` on iOS; not comparable across platforms, so budget each platform's baseline) `jank` (% of frames past their deadline) and `hitch` (ms lost to them per second), from the app's own frames on both platforms (iOS 18+); there is no `fps`, budget on jank. `initialDisplay` and `fullDisplay` (ms) come from the app's own paint events: declare which `performance.measure` ends the screen with `perf.display({ full: 'posts.lcp' })` (and `initial` for a first-frame measure; a cold launch defaults it to `app.fcp`). The screen must report it, e.g. a `MeasurementView` whose `onFirstDrawnFinished` calls `performance.measure(name, { start, end: uptimeMs })`; an event that never fires gives `n/a`. Sampling is every 100 ms on both (both stream from the app's perfkit-sdk lab mode, so build with `perfkit-cli build ios|android`), so a short `run` snaps to the bracketing samples (`windowMs`, `sampleCount` in the report); on Android the window ends when the app stops drawing frames after `run`.

## When to use

A request to measure, benchmark, or budget a screen/interaction, or "with N items of data". Not for functional checks (use plain e2e `test()`).

## Contract API

```ts
import { expect } from 'e2e';
import { mock, perf } from 'perfkit-cli';

// config: scoped calls, BEFORE the tests they apply to (file level, or inside perf.describe)
perf.mock('GET /users', mock.generate('User', { items: 900, seed: 42 }));
perf.iterations({ warmup: 2, measured: 5 });
perf.display({ full: 'users.lcp' }); // the app's performance.measure that ends the screen (iOS)
perf.budget('fullDisplay', { p50: 500, p95: 800 });

perf('title', async ({ agent, screen, measure }) => {
  // 1. reach the starting point (runs once)
  // 2. measure(name, { run, reset, ready })
});
```

- Files: `performance/<name>.perf.ts` (picked up by the `tests` glob in `e2e.config.ts`).
- **Config calls** (`perf.mock`, `perf.iterations`, `perf.budget(metric, { p50?, p95? })`, `perf.timeout(ms)`, `perf.device({ … })` (reference device, see below)) run while the file loads and apply to the `perf()` tests registered **after** them. **Never put one inside a test body: it throws.** `perf.describe(title, () => { …config…; perf(…); perf(…) })` scopes them to its tests (several tests sharing one mock); the report title becomes `describe › test`. Inner scopes override: mock per route, budget per metric, iterations/timeout replaced. The describe body is synchronous.
- **Full titles (`describe › test`) must be unique across `performance/`** (a loop calling `perf()` with one title counts): runs select by title and reports match by it. Duplicates fail every contract-loading command early, naming both files; rename one or wrap it in a different `perf.describe`.
- **Per platform.** Values that differ per platform: `perf.platform('ios', () => { perf.budget('fullDisplay', { p50: 1200 }) })` (only `perf.budget` and `perf.environment` inside; Android reports n/a for display metrics) or per option, `perf.environment({ install: { ios: 'keep', android: 'clear-data' } })`. Don't read env vars in the contract to branch on platform.
- **Device and build are not in the contract.** The device a test runs on is `perfkit-cli run --device <x>`, else the e2e target's `mobile({ device })` in `e2e.config.ts` (see Device rule); perf builds are always Release. Don't write `device:`/`build:` in the old options object. The old `perf(title, { data, iterations, budgets }, body)` overload still works but is `@deprecated`: don't write new contracts with it, and convert old ones when you touch them.
- **`perf.device({ ios?, android? })` is the REFERENCE device for budgets, not a device choice and never a failure.** Budgets are absolute numbers that only mean something on the device they were measured on. Name that device next to the budgets, per platform, with `kind` always given: `perf.device({ ios: { name: 'iPhone 17 Pro', kind: 'simulator' }, android: { name: 'Pixel 8', kind: 'device' } })` (ios kind `'simulator' | 'device'`, android kind `'emulator' | 'device'`, optional `os: 'Android 15'`). A string or a top-level `{ name }` throws at load. The test runs on any device; on the reference device budgets are enforced as usual; on any other the run warns once (`reference device Pixel 8, ran on Pixel 6: budgets not enforced`) and every budget shows as `not enforced` (neither pass nor fail, not in the exit code) in the console, HTML report and JSON. Reference = same platform + same kind + same model; a different `os` only warns. Without `perf.device`, budgets are enforced everywhere. `compare` ignores budgets either way. Don't use it to try to pin a run to a device: pass `run --device` for that.
- `measure(name, { run, reset, ready })`: **only `run` is the measured interaction and only the loop repeats**. `reset` and `ready` are **required**: `reset` returns to the starting point, `ready` (a locator) is asserted visible after every reset. No hidden auto-reset. `measure` also takes its own `iterations`/`budgets` as a per-measure override.
- `run` should end with an `expect(...)` on the "fully displayed" signal (e.g. `Loaded 900 users`), so the iteration ends when the content is there.

## Reaching the starting point

Run once, before `measure`. Use `agent.act('open the Home tab')` when you don't know the locators, or deterministic steps (`await screen.getByRole('tab', { name: 'Home' }).tap()`) when you do. **Always follow an `agent.act` with an `expect(...)` on a locator**: that check is what lets e2e record the step in its replay cache, so later runs replay it without a model call (see the e2e `agent` topic).

## App start: no body needed

`perf.startup();` registers the cold start test: every iteration stops and starts the app, measured from process start to first paint (`initialDisplay`); add `perf.display({ full: 'home.lcp' })` above it when the app reports its own measure for the first screen. Don't write an app start test by hand with `app.restart()`. A project with no contract at all runs this test by default (`perf.config.ts` `startup: { full: 'home.lcp' }` names the measure then), so "measure startup" needs no file. Once there is any contract the default goes away: keep startup covered with `perf.startup();`.

## Reset: prefer deterministic

A deterministic reset is ~10x faster than an agent one (an `agent.act` reset costs ~2.2 s per iteration even from cache). Find a stable locator, then tap it:

- going back one screen: `app.back()`. It works on both platforms: iOS taps the navigation-bar back button, Android sends system back. Don't use `getByTestId('BackButton')`: that ID exists only on iOS (UIKit's default); Android's toolbar up button has none. If a custom left header button sits before Back on iOS, `app.back()` may tap it instead: use a testID you set on the real back control.
- Find locators with the e2e MCP (`open_session`, `observe`, `locate`) or by reading the component. Prefer testID/role over text.

Only use an agent reset when there is no stable locator (the one place to do it):

```ts
reset: () => agent.act('go back to the Home tab'),
ready: screen.getByText('Open user list'),   // required either way; also what makes the act cacheable
```

## Mocks

`perf.mock(route, spec)` declares a mock. Route forms: `GET /users` (the app's `default` origin), `GET api:/users` (an alias from the app's `origins` map), `GET https://cdn.example.com/feed` (literal origin); `GET /users/:id` matches any one segment and serves one body. No query string in a route:

| Use | When |
| --- | --- |
| `mock.generate('User', { items: 900, seed: 42 })` | the shape is a `type`/`interface` in `src/` (`src/api/types.ts`); you know the count |
| `mock.describe('300 users, very long names (40+ chars), 10% missing avatars', { seed: 7 })` | the data is described in words; the model picks count and shape from the API type declarations in `src/api` |

- The model writes a deterministic generator once; fixtures land in `performance/generated/*.mock.json`, keyed by a hash of the options plus **type declarations only** (comments and whitespace don't change it). A changed hash regenerates (one model call) and deletes the old fixture. Same hash: reused, no model.
- Always set `seed`. The route must name the method and match the app's request path (`GET /users`, not `/users`). A request no mock serves is blocked with `503` and one console warning; a perf run never reaches the real network.
- The app must be wired once: `startPerfMocking({ origins, bundle })` from `perfkit-cli/native`, by default in `src/api/mocking/index.ts`, behind `PERF_MOCKING`. `origins` maps an alias to each host the app calls (`{ default: API_BASE, auth: AUTH_BASE }`; `API_BASE` is in `src/api/client.ts`); a host not listed, and a route a test does not mock, is an unmocked request: blocked (503) by default, sent to the real network with `perf.network({ unmocked: 'passthrough' })`. Either way it is recorded, and the report warns when one starts or is in flight inside a measured window (so mock it, or accept the noise). Mocking is compiled only into `npm run perf:build`; `ios:release` has none.
- A contract with no `perf.mock` is fine for screens that make no requests.
- `perfkit-cli mocks` finds each test's mocks by importing the file (no device, test bodies never run), so everything a fixture needs must be in the config calls, not computed inside a body.

## Workflow

0. **New project?** `npx perfkit-cli init --dry-run` shows the plan, `npx perfkit-cli init` applies it (e2e config `tests`/`reporters`, example contract, `startPerfMocking` wiring file + its import in the app entry, the chosen device in the e2e target's `mobile({ device })`, the Babel env-inline plugin, `perf*` scripts, `.gitignore`; no `perf.config.ts`). It steps through `@clack/prompts` like `e2e init` (API base URL, mocking, platforms, device from the booted simulators/devices); each step has a flag, and `--yes` or no TTY takes the defaults (`perfkit-cli init --help` lists them). Idempotent, never overwrites. Full docs: `packages/perf/README.md`. After editing the package sources run `npm run build -w perfkit-cli` (the app and the `perf` bin use `dist/`).
1. **Learn the screens**: e2e MCP (`open_session`, `observe`, `tap`, `locate`) or read the app's screens and API client. Find the entry path, the "fully loaded" text, the back locator, the API route and type.
2. **Write** `performance/<name>.perf.ts` (copy the example below; the device is already on the e2e target).
3. `npm run perf:mocks` (optional; `perf:build` does the same): imports the contracts only (bodies don't run) and resolves/generates fixtures without a device; fix route/type errors here. Narrow with `npm run perf:mocks -- performance/x.perf.ts` or `-- --grep <title>`; `-- --prune` (all contracts, no filter) deletes fixtures no contract uses.
4. `npm run perf:build` (`perfkit-cli build ios`; `perf:build:android` for Android; optional test filters decide what gets bundled, e.g. only app start; `perfkit-cli run` then fails upfront, before any device work, if it selects a test outside the bundle): makes the fixtures current (with `perf.config.ts` `mocks: { autoGenerate: false }` it fails instead and asks for `perfkit-cli mocks`), writes `.perf/build-manifest.json` and the gitignored `performance/generated/__bundle__.js`, then makes the Release build with mocking (needs free disk; "No space left on device" → stop and tell the user). Always Release; it works the command out itself (Expo: `expo run:<platform> --configuration Release` / `--variant release`; bare React Native: `react-native run-<platform> --mode Release` / `release`, with `--no-packager`). An optional `perf.config.ts` (`build: { ios, android, cwd?, env? }`, string or argv) overrides it; a project with neither `expo` nor `react-native` and no override fails with an example. On Android perf adds an init script that adds the `perf://` intent filter to the merged release manifest (no edits to `android/`; with several adb devices pass `--device <serial>`). The command gets `PERF_MOCKING=1` (the same name for Expo and bare React Native; the Babel plugin `perfkit-cli/babel`, which `perfkit-cli init` adds to `babel.config.js`, inlines it; `perfkit-cli build` clears Metro's transform cache around the build). `perfkit-cli build ios --dry-run` prints the resolved command and env. Details: README "Building".
5. `npm run perf:ios` (or `perf:android`; script `"perf:ios": "perfkit-cli run --target ios"`: exactly one `--target`, else it exits 2 and lists the targets of `e2e.config.ts`; never generates mocks, fails fast with "Run perfkit-cli build" when the test isn't in the build or its mocks changed): runs `performance/**/*.perf.ts`; files you pass replace that default (`npm run perf:ios -- performance/x.perf.ts` runs only that file; the `--` is needed before files and flags). Other e2e flags pass through.
6. Read the CLI summary (per test p50/p95, budget pass/fail) and `performance/reports/index.html` (every iteration, steps, cache source). Report cpu/memory/jank as measured, and say when a display value is `n/a` (the app never reported the measure you named).
7. **Changed code that a contract measures? Compare with the base before you call it done**: `npx perfkit-cli compare ios` (or `android`; add contract filters to narrow it, e.g. `compare ios posts`). It builds the base commit (default: where HEAD left `main`) and the working tree, runs them alternately on the same device and prints one line per metric: `REGRESSION`, `unclear`, `improved` or `same` (proven: the whole interval inside the metric's same margin: the threshold, 12.5% for cpu, 10% for jank; `compare.sameMargin` sets it), with p50/p95 and a 95% interval; `hitch` shows as `info` (measured, never judged, never fails the compare). Exit code 1 = a regression (p50 more than 5% worse and significant), 0 = none, 2 = could not compare. Use `--json` to read the summary, `--base <ref>` for another base, Launches are adaptive by default (3 to 10 pairs, stops when every metric is a regression, an improvement or proven same; the table shows `(decided at N)`; `compare.waitFor` in `perf.config.ts` lists the metrics it waits for); `--alternations <n>` gives a fixed count (min 3) when run time must be predictable. **Report it the same way every time:** after `compare` finishes, run `npx perfkit-cli compare show --format md`, paste its output into your answer **unedited** (never retype or paraphrase the table), then add one or two lines of your own: for a `REGRESSION`, the change in the diff that likely caused it; for `unclear`, that more `--alternations` would settle it (its range column says the margin it needed); do not "fix" a regression by loosening `--threshold`. `compare show` re-renders the saved result with no build or device (`--format text` is the terminal table; the exit code is the saved verdict's). `compare` also writes `index.html` next to `compare.json` (per-launch values in ABAB order, links to each launch's run report); tell the user its path, `compare show --format html` rewrites it. `perf.runs` and budgets don't apply in compare: `--alternations` sets launches per side, iterations come from the test. The base needs the perfkit wiring too, so on a project that adds perfkit in the same branch use an older ref that has it, or skip compare. Already have both builds? `compare --base-app <apk|.app> --head-app <apk|.app>` builds nothing; both must be made by `perfkit-cli build` with the current contracts. A launch that fails is run once more and named in the warnings: pass that on, and if one build keeps failing, look for a crash in the change before blaming the device. No phone here? `npx perfkit-cli pack [--base <ref>]` builds both without one and writes `.perf/pack/`, which `npx @callstack/cli regression run` (or its GitHub Action) runs on a real phone.
8. **Need budgets? Capture them on main, don't guess.** `npx perfkit-cli budget capture ios posts --device <sim>` (`android` likewise; `--dry-run` first to read the diff) measures 5 launches on that device, adds 20% headroom (`--headroom`), and writes `perf.budget(...)` **and** `perf.device(...)` for that platform into the contract; you never type the device. Then review the git diff and commit it. Do this on `main` (or deliberately when a change is meant to move the numbers); on a feature branch use `compare`, which measures its base fresh and ignores budgets. It only changes the captured platform (a platform-independent budget becomes `{ ios: new, android: old }`), refuses when the test already names another reference device (rerun on that device, or `--replace-reference` to move it), skips metrics with no data and says so, and refuses with the tests named when one scoped budget would also reach tests that measured different numbers or were not captured (give each its own `perf.describe`). Don't hand-edit captured numbers up to make a run pass: investigate the regression.

## Worked example

Request: "measure how long the user list takes to open with 900 users; p95 under 800 ms".

```ts
// performance/user-list.perf.ts
import { expect } from 'e2e';
import { mock, perf } from 'perfkit-cli';

perf.mock('GET /users', mock.generate('User', { items: 900, seed: 42 })); // type User in src/api/types.ts
perf.iterations({ warmup: 2, measured: 5 });
perf.budget('fullDisplay', { p95: 800 });

perf('user list, 900 rows (generate from type)', async ({ agent, screen, measure, app }) => {
  await agent.act('open the Home tab');                       // starting point, once
  await expect(screen.getByText('Open user list')).toBeVisible(); // lets e2e cache the act

  await measure('open-list', {
    run: async () => {
      await screen.getByText('Users').tap();
      await expect(screen.getByText('Loaded 900 users')).toBeVisible(); // full display
    },
    reset: () => app.back(),                                     // deterministic, both platforms
    ready: screen.getByText('Open user list'),
  });
});
```


## Device rule

The device is the e2e target's own, in `e2e.config.ts`, never in a contract:

```ts
{ name: 'ios', engine: mobile({ platform: 'ios', device: 'iPhone 17 Pro' }), app: { bundleId: '…' } },
```

It is enforced after `app.open()`: it must equal the actual device name **exactly** (case-insensitive, whitespace-collapsed; a UDID or adb serial in `device` also matches), else the test fails early with `perf device mismatch`. `iPhone 17` does NOT match `iPhone 17 Pro`. No literal `device` on the target: nothing is enforced. The actual device comes from the live `e2e-*` agent-device session, falling back to booted simulators (`xcrun simctl`). `perfkit-cli init` lists the booted simulators/connected devices and writes the pick into the target unless it already has one. Builds are always Release; the report records `build: release`.

### Another device without a rebuild: `perfkit-cli run --device <name|UDID|serial|AVD>`

Precedence: `--device` flag > `e2e.config.ts` `mobile({ device })` (`perf.device` is only the reference device for budgets). `perfkit-cli build` keeps a copy of the app it installed (`.perf/build/<platform>/`) and records it in `.perf/build-manifest.json`; `run --device X` runs if X has that build, installs the kept copy first if the app is missing or something else is there (it says so), and stops with the reason and the exact `perfkit-cli build <platform> --device X` command when no copy was kept, the contracts changed since the build (`rebuild: contracts changed`), or a simulator build meets a phone. A phone that refuses the kept build (signing) gets "rebuild for this phone". Switching simulators/emulators/arm64 phones never needs a rebuild; an Android emulator must be running. Do not use physical devices unless the user asked.

## Permissions

A permission prompt during a run skews the metrics. Grant up front with the e2e target's `app.permissions` in `e2e.config.ts` (`{ camera: 'grant', notifications: 'grant', ... }`); perfkit-cli has no option of its own. iOS simulator: e2e presets it on launch. Android: perfkit-cli applies the literal map via `device.setPermission` before each contract launch. Physical iPhone: grant by hand first. If a prompt shows in a failing run, add the permission to `app.permissions`. Details: README "Permissions".

## Limits

`perfkit-cli build` writes the mocks into the app as `performance/generated/__bundle__.js` (gitignored, one contract per selected test, bodies deduplicated). The app serves every intercepted request from it, in memory, with no network; `perfkit-cli run` relaunches the app on the test's contract (iOS launch argument `-PERF_CONTRACT <id>`, Android `perf://contract/<id>` deep link after `am force-stop`), so tests that mock the same route with different bodies each see their own. Rebuild after changing a contract's mocks or the set of tests. Mocking is JS-level (`fetch`/XHR): native-layer requests and `react-native-nitro-fetch` aren't intercepted, and mocks ignore the query string. `app.open()`, `app.restart()` and `app.clearState()` in a test body keep the contract; an app opened by hand has none, so its mocked requests fail with an error. On Android the app's JS `Linking` never sees `perf://` links. Details: `docs/mock-interception.md` in the perfkit-cli repository.
