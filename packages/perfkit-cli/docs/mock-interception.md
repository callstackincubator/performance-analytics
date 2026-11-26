# perfkit-cli mock interception

## Summary

Mock data is compiled into the perf build. `perfkit-cli build` writes every selected test's mocks into one JS file inside the app, and an in-app interceptor answers `fetch` and `XMLHttpRequest` calls for mocked routes from memory. There is no host server, no transport (`adb reverse`, LAN) and no network request for a mocked route, so nothing outside the measured code can slow, drop or reorder a mocked response.

`perfkit-cli run` picks which test's mocks are active by launching the app with that test's id.

## How it works

```mermaid
flowchart LR
  C["perf.mock(route, spec)<br/>in performance/*.perf.ts"] --> F["generated/*.mock.json<br/>(committed)"]
  F -->|perfkit-cli build| B["generated/__bundle__.js<br/>(gitignored)"]
  F -->|perfkit-cli build| M[".perf/build-manifest.json<br/>(test id + mocks hash)"]
  B -->|Metro, behind PERF_MOCKING| A["app: startPerfMocking<br/>patches fetch / XHR"]
  M -->|checked by perfkit-cli run| R["perfkit-cli run"]
  R -->|"-PERF_CONTRACT id (iOS)<br/>perf://contract/id (Android)"| A
  A --> S["serves that test's bodies<br/>from memory"]
```

1. **Fixtures.** Each `perf.mock(route, spec)` resolves to a fixture in `performance/generated/*.mock.json` (see the README, "Fixtures and caching"). Fixtures are committed.
2. **Build.** `perfkit-cli build ios|android [test filters]` makes the selected tests' fixtures current, then writes two files: `.perf/build-manifest.json` (each test's id and mocks hash) and `performance/generated/__bundle__.js`. Then it runs the Release build command with `PERF_MOCKING=1`.
3. **Bundle.** `__bundle__.js` has two maps: `contracts` (test id → canonical route → fixture id) and `bodies` (fixture id → JSON string). Identical bodies are stored once. It is derived from the fixtures on every build, so it is gitignored (`perfkit-cli init` adds the line).
4. **Interceptor.** The app's wiring file (`src/api/mocking/index.ts` by default) calls `startPerfMocking({ origins, bundle })` inside a `process.env.PERF_MOCKING === '1'` guard. The `perfkit-cli/babel` plugin inlines the flag, so a normal build drops the guard, the interceptor and the bundle.
5. **Contract selection.** `perfkit-cli run` launches the app fresh with the test's id. The interceptor reads it before serving anything and serves only that test's routes.

## Wiring

```ts
// src/api/mocking/index.ts (written by perfkit-cli init)
if (process.env.PERF_MOCKING === '1') {
  const { startPerfMocking } = require('perfkit-cli/native') as typeof import('perfkit-cli/native');
  startPerfMocking({
    origins: { default: API_BASE, auth: AUTH_BASE },
    bundle: require('../../../performance/generated/__bundle__'),
  });
}
```

Keep both `require()` calls inside the guard. `baseUrl: X` is sugar for `origins: { default: X }`; pass one or the other.

## Routes and origins

A contract route is `METHOD target`. The query string and `#hash` are not part of a route (a route containing `?` or `#` is invalid).

| Form | Example | Meaning |
| --- | --- | --- |
| default origin | `GET /posts` | origin alias `default` |
| alias | `GET api:/posts` | alias declared in `origins` |
| literal origin | `GET https://cdn.example.com/feed` | that exact origin; no `origins` entry needed |

- **`origins` is app-owned.** It maps an alias to an absolute URL (`{ default: API_BASE, auth: AUTH_BASE }`) because the app knows its hosts per environment. A value may carry a path prefix (`https://x.com/v1`); then routes are relative to it. The longest matching origin wins.
- **Normalisation.** Scheme and host are lowercased and the default port is dropped. Queries and hashes are ignored when matching.
- **`:id` segments.** `GET api:/posts/:id` matches any single non-empty segment and serves **one body** for all of them. Exact routes win over `:id` routes; among `:id` routes, the one with most literal segments wins.
- **Aliases the app doesn't declare.** If a bundled contract mocks `auth:` and `origins` has no `auth`, the interceptor warns at start and those routes never match.
- **Literal origins** are intercepted from the first request, before the contract is known.

## Requests no mock serves

A perf run never reaches the real network. There is no option to change this.

| Request | Result |
| --- | --- |
| mocked origin, route in the active contract | `200`, `content-type: application/json` |
| mocked origin, route not in the contract, or an unknown contract id | `503`, no body, one warning per route |
| mocked origin, no contract id (app opened by hand) | `fetch` rejects and XHR fires `error`, with a console error saying to start the app through `perfkit-cli run` |
| any other http(s) origin | `503`, no body, one warning per origin |
| non-http(s) URL (relative, `data:`, `file:`) | untouched |

"Mocked origin" means an `origins` value or a literal origin used in the bundle. Passing the removed `unmocked` option throws.

## Fixtures vs the bundle

| | Fixtures `performance/generated/*.mock.json` | Bundle `performance/generated/__bundle__.js` |
| --- | --- | --- |
| Source of truth | yes (data, generator, hash, owner) | no, derived |
| Git | committed | gitignored |
| Written by | `perfkit-cli mocks` or `perfkit-cli build` | `perfkit-cli build`, every time |
| Contains | one route's data | the selected tests' routes and bodies |

Filters decide what gets bundled. `perfkit-cli build android home` bundles only the matching tests, for example to measure app start or the home screen alone, and records the filters in the manifest (`filters`). A run that selects a test outside the bundle fails before any device work (see below).

## `mocks.autoGenerate` and the run-time check

`perf.config.ts` → `mocks: { autoGenerate }` decides what `perfkit-cli build` does when a fixture's hash changed or the fixture is missing:

- `true` (default): warns and regenerates (one model call per fixture).
- `false`: fails before the build and asks you to run `perfkit-cli mocks`, then build again.

`perfkit-cli run` **never generates**. Before any device work it lists the tests the run selects (`e2e list` with the same files and selection flags) and compares them with `.perf/build-manifest.json`. If any are missing it exits with code 2, listing them, the filters the bundle was built with, and the rebuild command. It fails rather than skips, because a skipped test can look like a pass in CI. Then, before launching, each test checks the manifest again:

- the test is not in the manifest → "isn't in the perf build. Run perfkit-cli build".
- its mocks hash differs → "Mocks for … changed since the last build. Run perfkit-cli build".

So the installed app always matches the contracts you are running.

## Contract selection per platform

The contract id is the test's full title (`describe › test`). It must be unique: two tests with the same title make `perfkit-cli build` fail.

| Platform | Launch | Read in the app |
| --- | --- | --- |
| iOS | relaunch with launch argument `-PERF_CONTRACT <id>` | `Settings.get('PERF_CONTRACT')`, synchronous |
| Android | `adb shell am force-stop <app>`, then open `perf://contract/<id>` into the app | `Linking.getInitialURL()`, awaited before the first mocked request |

A plain launch carries no id, and a deep link into a running app only reaches `onNewIntent`, which is why Android force-stops first. The Android launch needs the adb serial: pin the device in `e2e.config.ts` (`mobile({ device })`) or attach one device.

**No id** (app opened by hand): every request to a mocked origin fails with an error; perfkit-cli never guesses a body. An **unknown id** serves nothing (`503`) and warns that the build is stale.

In a test body, `app.open()`, `app.restart()` and `app.clearState()` all relaunch on the test's contract:

- `clearState` on Android runs `pm clear` over adb, then the contract launch.
- `clearState` on iOS runs e2e's own `clearState` (clear, then a plain launch), then relaunches with the contract. Requests made during that brief plain launch log the no-contract error.

**Android hides the link from the app.** After reading its contract, `startPerfMocking` wraps React Native's `Linking`: `getInitialURL()` resolves `null` for a `perf://` URL and `addEventListener('url')` skips them. React Navigation `linking`, `expo-linking` and Expo Router read `Linking`, so they never see it. Native code that reads `getIntent().getData()` directly still does.

## Android: the init script

`perfkit-cli build android` adds the `perf://` intent filter to the app's **merged release manifest** with a Gradle init script, `packages/perfkit-cli/android/perf.init.gradle`. The app's `android/` project is not edited and normal builds never see it. The script runs only when `PERF_MOCKING=1`, finds the launcher activity in the merged manifest and adds a `VIEW`/`DEFAULT`/`BROWSABLE` filter with `data scheme="perf"` to it. It applies to the release build type, all flavors.

| Project | How the script is passed |
| --- | --- |
| Bare React Native | `react-native run-android --mode release --extra-params "--init-script <perfkit-cli>/android/perf.init.gradle"` |
| Expo | `expo run:android` cannot take Gradle flags, so perf runs `npx expo prebuild --platform android --no-install` when `android/` is missing, then `./gradlew installRelease --init-script <perfkit-cli>/android/perf.init.gradle -PreactNativeArchitectures=<abi>` in `android/`. With several adb devices attached, name one with `perfkit-cli build android --device <serial>` (Gradle installs on every connected device; the build refuses to run otherwise) |
| Custom `build.android` in `perf.config.ts` | untouched: pass `--init-script <perfkit-cli>/android/perf.init.gradle` yourself and keep `PERF_MOCKING=1` (set by perf) reaching Gradle |

## Limits

- **JS-level only.** `fetch` and `XMLHttpRequest` (so axios) are intercepted. Requests from native code, `react-native-nitro-fetch`, WebSockets and other native modules are not.
- **Not query-sensitive.** A route ignores the query string: `GET /posts?page=2` and `?page=3` get the same body. Per-route delay is not supported either.
- **One body per route** (`:id` included): a mocked route can't return per-id data.
- **`--extra-params` and spaces.** Bare React Native passes the init script through `--extra-params "--init-script <path>"`, which splits on spaces. A perfkit-cli install path containing spaces breaks the Android build; install it where the path has none, or use a custom `build.android` that quotes it.
- **Display metrics come from the app, iOS only.** A mock's item count moves `fullDisplay` only through the app's real render time; see `perf.display` in the README.
