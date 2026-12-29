# Callstack regression testing

Builds the app before and after a pull request, has the Callstack platform compare the two on a real
phone, Android or iPhone, and keeps one comment on the pull request up to date with the result.

## Usage

```yaml
name: Regression testing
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
  pull-requests: write

jobs:
  compare:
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
          # Optional. Keep a comment with the result on the pull request.
          comment: true
          # Optional. Days to keep the app and tests after the run, up to 30, to run it again from the dashboard.
          keep-days: 0
          # Optional. Minutes the action may take in all. Keep the job's timeout-minutes above it.
          timeout-minutes: 60
          # Optional. Platform URL, for a self-hosted instance.
          host: https://platform.callstack.com
          # Optional. Version of @callstack/cli that sends the apps and waits for the result.
          cli-version: latest
          # Optional. Token to comment on the pull request with.
          github-token: ${{ github.token }}
```

Every input but `api-key` is shown with its default, so leave out the ones you don't change.

## Requirements

| What                   | Why                                                                                                                                                       |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `callstack regression` | Set it up in the app with `npx @callstack/cli regression init`. The app's startup is always compared, beside its own perf tests, so no test is needed to start. |
| Installed dependencies | The apps are built with the project's own `@callstack/cli`, so install the dependencies (`npm ci` or your package manager's) before the action.        |
| Node and Java          | Node 24, and Java 17 to build the Android app, set up before the action.                                                                                  |
| `CALLSTACK_API_KEY`    | The project's CLI key, from its **Settings** on the platform, saved as a repository secret.                                                               |
| `permissions`          | `contents: read`, and `pull-requests: write` for the comment.                                                                                             |
| Runner                 | `ubuntu-latest` or a macOS runner. iOS needs macOS.                                                                                                              |

## iOS

> [!NOTE]
> iOS doesn't work yet. It needs a release of `@callstack/cli` that can pack iOS tests. With 0.2.1, the job
> fails with `only Android tests can be packed for now`.

With `platform: ios`, the action builds both apps with Xcode for any iPhone, so the job runs on a macOS
runner:

```yaml
jobs:
  compare-ios:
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

## Release the runner after upload

When the platform and `@callstack/cli` support `--github-check`, set `wait: false` alongside
`api-key`. Use the default checkout and give the job `contents: read` and `id-token: write`.
Connect the Callstack GitHub App to the project repository with write access to checks.

The Action exits once the platform has registered a check and accepted the run. The App publishes
the verdict on the tested commit. In this mode the check replaces the PR comment, and the JSON
output describes submission. To stop a submitted run, use its dashboard page.

After the first successful check, require **Callstack Regression Testing / your-project (android)**
in the branch rules. Use the actual project slug and platform, and select the Callstack App as
the source. Keep the submission job required too. A green submission alone says nothing about
the comparison. Rerun the workflow to replace the check.

For a merge queue, include the `merge_group` trigger. Forks that cannot read the CLI key
cannot publish the required check.

## Inputs

| Input               | Required or optional | Default                          | Description                                                                                                                                             |
| ------------------- | -------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `api-key`           | **Required**         |                                  | The project's CLI key, from its **Settings** on the platform. Pass it from a secret.                                                                    |
| `platform`          | Optional             | `android`                        | Platform to build and compare the app on, `android` or `ios`. Any other value fails the job before anything is built. See [iOS](#ios).                  |
| `working-directory` | Optional             | `.`                              | Folder of the app, with its `e2e.config.ts`. Its dependencies have to be installed.                                                                     |
| `base`              | Optional             | the pull request's base          | Branch, tag or commit to compare with. By default, the commit the pull request merges into, or the commit before a push.                                |
| `tests`             | Optional             | every test                       | Only run the tests whose file name or title contains one of these words, separated by spaces and ignoring case. A full file name runs just that file. |
| `wait`              | Optional             | `true`                           | Set to `false` to let the GitHub App report the result after the runner exits. |
| `comment`           | Optional             | `true`                           | Keep a comment with the result on the pull request. Needs `pull-requests: write`.                                                                       |
| `keep-days`         | Optional             | `0`                              | Days to keep the app and tests on the platform after the run, up to 30, so it can run again from the dashboard. With `0` they're deleted once it's over. |
| `timeout-minutes`   | Optional             | `60`                             | Minutes the action may take in all, from building the apps to the result. It fails once they're up. Keep the job's own `timeout-minutes` above it.      |
| `host`              | Optional             | `https://platform.callstack.com` | Platform URL, for a self-hosted instance.                                                                                                               |
| `cli-version`       | Optional             | `latest`                         | Version of `@callstack/cli` that sends the apps to the platform and waits for the result. The apps are built with the project's own version.            |
| `github-token`      | Optional             | `${{ github.token }}`            | Token to comment on the pull request with.                                                                                                              |

## Outputs

| Output   | Description                                                                   |
| -------- | ----------------------------------------------------------------------------- |
| `result` | Path of the result as JSON, or the submission report with `wait: false`. |

## Result when waiting

| The job                   | When                                                                                                 |
| ------------------------- | ---------------------------------------------------------------------------------------------------- |
| passes                    | Nothing regressed. Metrics too noisy to judge are marked unclear in the comment.                     |
| fails                     | A metric regressed, or there's no result. To only report, add `continue-on-error: true` to the step. |
| is skipped with a warning | The pull request is from a fork, which can't read the key.                                           |

When the job is cancelled or times out, the run on the platform stops too and gives its device back. A run
can also be stopped from its page on the dashboard.

> [!NOTE]
> Stopping a run doesn't work yet. It needs a release of `@callstack/cli` with `regression stop`, which 0.2.1
> doesn't have. Until then, the run goes on until it finishes.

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

The action runs `callstack regression pack`, then `callstack regression run`. To run the same comparison
without CI:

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
