# Callstack regression testing

The Action builds both versions of your app, uploads them and exits once the platform accepts
the run and creates a GitHub check. The Callstack GitHub App reports the result on the tested
commit. The runner is free for other work while the platform waits for a phone and compares the builds.

## Usage

```yaml
name: Callstack Regression Testing
on:
  pull_request:
  push:
    branches: [main]

concurrency:
  group: regression-testing-${{ github.ref }}
  # A pull request's new commits replace its run. Runs on the default branch finish instead: they save the caches.
  cancel-in-progress: ${{ github.event_name == 'pull_request' }}

permissions:
  contents: read
  id-token: write

jobs:
  submit:
    name: Build and submit
    runs-on: ubuntu-latest
    timeout-minutes: 360
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v6
        with:
          node-version: 24
      - uses: actions/setup-java@v5
        with:
          distribution: temurin
          java-version: 17
      - run: npm ci
      - uses: callstackincubator/performance-analytics/actions/regression-tests@main
        with:
          # Required. The project's CLI key, from its Settings on the platform.
          api-key: ${{ secrets.CALLSTACK_API_KEY }}
          # Optional. Platform to build and compare the app on, android or ios. See iOS below.
          platform: android
          # Optional. Folder of the app, with its e2e.config.ts.
          working-directory: .
          # Optional. Branch, tag or commit to compare with. Empty: the commit the pull request merges into, or the one before a push.
          base: ""
          # Optional. Only the tests whose file name or title contains one of these words, separated by spaces. Empty: every test.
          tests: ""
          # Optional. Days to keep the app and tests after the run, up to 30, to run it again from the dashboard.
          keep-days: 0
          # Optional. Minutes allowed for building and submitting the apps. Keep the job's timeout-minutes above it.
          timeout-minutes: 60
          # Optional. Platform URL, for a self-hosted instance.
          host: https://platform.callstack.com
          # Optional. Version of @callstack/cli that submits the apps and registers the check.
          cli-version: latest
```

Every input but `api-key` is shown with its default, so leave out the ones you don't change.

## Requirements

| What                   | Why                                                                                                                                                       |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `callstack regression` | Set it up in the app with `npx @callstack/cli regression init`. The app's startup is always compared, beside its own perf tests, so no test is needed to start. |
| Installed dependencies | The apps are built with the project's own `@callstack/cli`, so install the dependencies (`npm ci` or your package manager's) before the action.        |
| Node and Java          | Node 24, and Java 17 to build the Android app, set up before the action.                                                                                  |
| `CALLSTACK_API_KEY`    | The project's CLI key, from its **Settings** on the platform, saved as a repository secret.                                                               |
| GitHub App             | Connect the Callstack GitHub App with Checks write access and link the project to this repository. |
| `permissions`          | Use `contents: read` for checkout and `id-token: write` for GitHub to verify the workflow identity. |
| Platform and CLI       | Both must support `--github-check`. Version 0.2.1 of `@callstack/cli` predates this option. |
| Runner                 | `ubuntu-latest` or a macOS runner. iOS needs macOS.                                                                                                              |

## iOS

> [!NOTE]
> iOS doesn't work yet. It needs a release of `@callstack/cli` that can pack iOS tests. With 0.2.1, the job
> fails with `only Android tests can be packed for now`.

With `platform: ios`, the action builds both apps with Xcode for any iPhone, so the job runs on a macOS
runner:

```yaml
permissions:
  contents: read
  id-token: write

jobs:
  submit-ios:
    name: Build and submit (iOS)
    runs-on: macos-latest
    timeout-minutes: 360
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v6
        with:
          node-version: 24
      - run: npm ci
      # Install the signing certificate and the provisioning profile the Release build uses here.
      - uses: callstackincubator/performance-analytics/actions/regression-tests@main
        with:
          api-key: ${{ secrets.CALLSTACK_API_KEY }}
          platform: ios
```

The builds are installed on the platform's iPhone as they are signed, so the runner has to be able to sign
the app's Release build, and its provisioning profile (development or ad hoc) has to list that iPhone. The
app is built with `xcodebuild` on the Xcode project in `ios/`, through its CocoaPods workspace when it has
a Podfile. Each platform keeps its base builds in a cache of its own, so a workflow can compare on both.
Gradle and ccache are only set up for Android.

## Block merging on a regression

Use the default checkout so the check covers the exact commit GitHub tests.
Require both checks in the target branch rules after a successful test run.

- **Callstack Regression Testing / Build and submit** confirms the platform accepted the run.
  In branch rules, select **Build and submit** from GitHub Actions.
- **Callstack Regression Testing / Results for your-project (Android)** reports the device result.
  Select the name with your project slug and platform, and choose the Callstack App as the source.

If you already require `compare` or an earlier App check, add the new requirements before removing
the old ones. Update the workflow on open PRs so their latest commits get both checks.

If you renamed the job or use the iOS example, select its exact job name for that platform.
With both checks required, the PR stays blocked while the result is pending and if the comparison
regresses, fails or is cancelled. Rerun the workflow to replace a check.

For a merge queue, include the `merge_group` trigger. Forks without the CLI key skip submission
and cannot satisfy the required check.

## Inputs

| Input               | Required or optional | Default                          | Description                                                                                                                                             |
| ------------------- | -------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `api-key`           | **Required**         |                                  | The project's CLI key, from its **Settings** on the platform. Pass it from a secret.                                                                    |
| `platform`          | Optional             | `android`                        | Platform to build and compare the app on, `android` or `ios`. Any other value fails the job before anything is built. See [iOS](#ios).                  |
| `working-directory` | Optional             | `.`                              | Folder of the app, with its `e2e.config.ts`. Its dependencies have to be installed.                                                                     |
| `base`              | Optional             | the pull request's base          | Branch, tag or commit to compare with. By default, the commit the pull request merges into, or the commit before a push.                                |
| `tests`             | Optional             | every test                       | Only run the tests whose file name or title contains one of these words, separated by spaces and ignoring case. A full file name runs just that file. |
| `keep-days`         | Optional             | `0`                              | Days to keep the app and tests on the platform after the run, up to 30, so it can run again from the dashboard. With `0` they're deleted once it's over. |
| `timeout-minutes`   | Optional             | `60`                             | Minutes allowed for building and submitting the apps. Keep the job's own `timeout-minutes` above it.      |
| `host`              | Optional             | `https://platform.callstack.com` | Platform URL, for a self-hosted instance.                                                                                                               |
| `cli-version`       | Optional             | `latest`                         | Version of `@callstack/cli` that submits the comparison. The apps are built with the project's own version.            |

## Outputs

| Output   | Description                                                                   |
| -------- | ----------------------------------------------------------------------------- |
| `result` | Path to the submission report JSON, including the run URL and `githubCheckId`. Read the final verdict in the GitHub check. |

The CLI sends the GitHub Actions identity token with the usual `POST /api/v1/regression-testing/runs/:id/start` request.
If you self-host, upgrade all platform instances first. The CLI checks for support before uploading.
If the start response lacks a valid check ID, the CLI requests a stop and fails the job.

After submission, stop the run from its dashboard page. The Action timeout only covers building and submitting.

## Caching

| Cache            | How it's used                                                                                                                                                                                                                                                                                                                                                                                |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Base app         | Built once per base commit and kept in the GitHub Actions cache, so a pull request's next runs only build its own app. Runs on the default branch also keep the app of the commit they test, so a pull request starting from that commit doesn't build its base at all. When something else is merged into the base branch, the next run compares with the new base commit and builds it if no run kept it. |
| Gradle           | Downloads are cached by [`setup-gradle`](https://github.com/gradle/actions/blob/main/docs/setup-gradle.md). Runs on the default branch save them and pull requests start from those, so run the workflow on pushes to the default branch as above.                                                                                                                                        |
| Native C and C++ | Compiled through [ccache](https://ccache.dev), cached the same way, so unchanged files aren't compiled again and the base reuses what the pull request's build compiled. It hooks in through the variables CMake and ndk-build read, so it works with React Native, Expo, Nitro modules, Flutter plugins or Kotlin with JNI. Kotlin, Swift and Dart aren't compiled by a C compiler, so ccache doesn't apply to them. |

GitHub shares a pull request's cache with that pull request only.

## Logs

Each run keeps the build logs as an artifact, `regression-testing-logs-<job>-<platform>-<attempt>`. Every Gradle
task is timed: the slowest end each build log, and `gradle-tasks-*.txt` beside it lists them all.
`ccache.txt` has the compiler cache's hits and misses.

## Run it from your terminal

The Action uses `callstack regression run --github-check`. To wait for the verdict locally, run the CLI without that flag.

```sh
npx @callstack/cli login
npx callstack regression pack --base main
npx @callstack/cli regression run
```

`callstack regression pack [test filters...] [options]` builds both apps, with no phone connected:

| Option                                  | Required or optional | Default                     | Description                                                                                                       |
| --------------------------------------- | -------------------- | --------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `test filters...`                       | Optional             | every test                  | Only the contract files with a test whose file name or title contains one of these. A file is always packed whole. |
| `--base <ref>`                          | Optional             | where `HEAD` left `main`    | Commit to compare with. `compare.base` in `perf.config.ts` sets another default.                                   |
| `--base-app <path>`, `--head-app <path>` | Optional, together   |                             | Pack these two finished builds instead of building. Both must come from `callstack regression build`.             |
| `--out <dir>`                           | Optional             | `.perf/pack`                | Where to write the package. What's there is replaced.                                                             |
| `--rebuild`                             | Optional             | off                         | Build the base again, even when a build of the same commit, tests and `@callstack/cli` is cached.                 |
| `--cleanup`                             | Optional             | off                         | Remove the base's worktree and its cached build afterwards.                                                       |
| `--cache-head`                          | Optional             | off                         | Also cache the head build, as the base build of its commit.                                                       |
| `--smoke`                               | Optional             | off                         | Pack the last Android perf build alone, to check that every metric comes back. It has nothing to compare, so `run` refuses it. |

`callstack regression run [dir] [options]` has the platform compare them on a phone and waits for the result:

| Option               | Required or optional | Default                                     | Description                                                                                                   |
| -------------------- | -------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `dir`                | Optional             | `.perf/pack`                                | The package `pack` wrote.                                                                                     |
| `--api-key <key>`    | Optional             | the saved login, or `CALLSTACK_API_KEY`     | The project's CLI key. One of the three is required.                                                          |
| `--host <url>`       | Optional             | `https://platform.callstack.com`, or `CALLSTACK_HOST` | Platform URL, for a self-hosted instance.                                                            |
| `--comment`          | Optional             | off                                         | Keep a comment with the result on the pull request. Needs GitHub Actions and a `GITHUB_TOKEN` that can write pull requests. |
| `--json <file>`      | Optional             |                                             | Write the result to a file.                                                                                   |
| `--keep-days <days>` | Optional             | `0`                                         | Days to keep the app and tests after the run, up to 30, so it can run again from the dashboard.               |
| `--github-check`     | Optional             | off                                         | Submit a GitHub App check and exit. Use without `--comment`. |
| `--no-wait`          | Optional             | off                                         | Only start the run.                                                                                           |

When waiting, `run` exits with `0` when nothing regressed, `1` for a regression, and `2` when there's no result.
