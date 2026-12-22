# Privacy and store disclosures for PerformanceAnalytics

Use this guide to review a production integration with your privacy team. It covers the upcoming SDK changes for Android and iOS, including the React Native and Nitro UI adapters. Check the versions in your shipped app, including the native libraries.

**Upgrading from 0.3.0 or earlier?** Older builds can include a persistent device ID, automatic touch tracking and arbitrary React Native measurement details. The updated uploader removes the legacy device ID from queued device fields. Previously recorded samples may still contain old labels, interactions and measurement details. If those files should never leave the device, call `withdrawConsent()` **before** the first new `init()`. Review old server data separately.

## What leaves the device

The SDK queues files in the app's local storage and sends batches to the `host` your app configures. A hosted provider may process the data for you. If you self-host, check your own proxies, logs, analytics storage, access and exports. Treat this as off-device collection when the server keeps data for reporting.

| Source | What to account for |
| --- | --- |
| Session and device | Random session and upload chunk IDs, timestamps, app and OS versions, device model, Android brand, screen properties, locale, CPU cores, memory and device classes. The session ID groups samples within a process and resets on withdrawal. |
| Android startup | Whole hours from first installation to session start and the app's ART compilation mode on Android 14 and later. The SDK omits the exact install timestamp and profile contents. |
| Performance | Launch and first paint, frames, hitches, CPU, memory, battery and thermal state where available. iOS MetricKit reports can cover multiple sessions. Background sampling defaults to off. Background upload of queued data can still occur. |
| React Native | Runtime version, performance mark and measure names, timings, event names such as clicks where supported, lifecycle changes and keyboard show/hide events. The keyboard integration does not capture typed text. Other libraries can also set mark and measure names. |
| Optional touch tracking | With `enableTouchTracking: true`, tap and scroll events, direction where applicable, view class and identifiers such as a test ID or accessibility identifier. Keep these static. Disabling this feature does not remove other interaction events. |
| App instrumentation | Screen names, transition labels, profiler IDs, custom metrics, units, outcomes and dimensions that your code supplies. Review any native extensions and integrations too. |
| Network and storage | The receiving service and infrastructure can see IP addresses and request metadata. Check logging, geolocation, retention, backups and any joins with accounts or other datasets. |

**Avoid promising anonymity.** Removing IDFV and Android ID still leaves timestamps, session IDs, device characteristics and labels. These can be identifying in combination. The SDK skips arbitrary React Native `performance.measure` details and Android accessibility descriptions. It cannot tell whether an explicit label is sensitive. Use `checkout.submit` and a small set of outcomes. Keep emails, account IDs, URL parameters, user-entered text, tokens and sensitive screen names out of all fields.

## Consent and user controls

1. Decide the legal basis, required disclosures and permissions for each market and use. Where consent is needed, show the notice and obtain it before initializing. Store the choice in the app and check it on every launch.
2. On withdrawal, persist the choice and call `PerformanceAnalytics.withdrawConsent()`. This stops production sampling, requests cancellation and clears unsent local data. Call it at startup if a previous run may have left data behind. Resume with `init()` only after a new opt-in. The app must handle server deletion separately, including uploads that already arrived.
3. For recording user activity, review [Apple's App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/) sections 2.5.14 and 5.1.1. Section 2.5.14 requires explicit consent and a clear visual or audible indication when it applies. Check [Google Play's User Data policy](https://support.google.com/googleplay/android-developer/answer/10144311?hl=en) for prominent in-app disclosure and consent requirements. A settings flag alone cannot communicate the choice.
4. Use an HTTPS endpoint in production. Keep the separately compiled regression lab out of distributed builds.

## App Store Connect

Open **App Privacy** and answer for the entire app, including third-party code and server use. With stored reports, answer **Yes** to collection. Use [Apple's definitions](https://developer.apple.com/app-store/app-privacy-details/) to review the following starting points.

| Data type | When to select it | Purpose to check |
| --- | --- | --- |
| Diagnostics → Performance Data | Launch, resource use, frame and responsiveness metrics | App Functionality for improving performance |
| Diagnostics → Other Diagnostic Data | Additional technical context used for diagnostics | App Functionality |
| Usage Data → Product Interaction | Launches and interactions, including React Native events, screens or gestures | App Functionality for diagnosis, Analytics when evaluating behavior or feature usage |
| Identifiers → Device ID or User ID | Older IDs, custom IDs, or a backend that uses data such as IP addresses as identifiers | All actual purposes |
| Other applicable types | Extra fields, joins or IP-derived location | Review each use separately |

For **Linked to You**, answer for each type. Choose unlinked only if protections before collection prevent identification and neither you nor partners reconnect the data to a person, account or device. A random session ID alone cannot establish that.

For **Tracking**, performance monitoring alone does not imply advertising tracking. Review any cross-company advertising links, ad measurement or disclosure to data brokers under [Apple's tracking rules](https://developer.apple.com/support/user-privacy-and-data-use/). If the app tracks, handle App Tracking Transparency separately. Never fingerprint a device.

Generate the privacy report from the release archive in Xcode. Check that the SDK's [privacy manifest](https://developer.apple.com/documentation/bundleresources/privacy-manifest-files) is present. It describes the baseline integration without identity enrichment or ad tracking. Reconcile the report with the actual data flow and update the app's answers, including additional uses.

## Google Play Console

Open **App content → Data safety**. Apply [Google's definitions](https://support.google.com/googleplay/android-developer/answer/10787469?hl=en) across all distributed variants.

| Question | Starting point for stored performance reports |
| --- | --- |
| Data collected? | Yes. Review **App info and performance → Diagnostics**, plus **Other app performance data** for metrics outside Diagnostics. Select **App activity → App interactions** for interactions such as screen visits or taps. |
| IDs or other types? | Check **Device or other IDs** against session identifiers, legacy builds, app installation IDs and backend joins. Add **User IDs** and other types if your app supplies them. |
| Purpose? | **Analytics** for measuring performance and diagnosing issues. Include other purposes only where used. |
| Shared? | A provider processing solely on your behalf under your instructions can qualify for the service-provider exception. Confirm the contract and actual use. Review onward transfers and connected tools separately. |
| Processed ephemerally? | No for reports stored beyond the request. |
| Required or optional? | Optional only if users can choose whether this data is collected. Check the actual experience across versions. |
| Encrypted in transit? | Verify every transfer in the app, including other SDKs, before answering yes. |
| Deletion? | Describe the request process actually available, including account deletion where applicable. Verify backend deletion with your provider. |

## Privacy notice starting text

Replace every bracketed item and remove any unused feature. Match your signed processing terms, retention periods and available controls.

> We use [provider or self-hosted service] to measure how quickly [app] starts and responds and to diagnose slow screens. We send [specific device and app details], session identifiers, timestamps, performance measurements and [actual interaction events and custom fields] to [recipient and processing locations]. [Describe IP handling, other uses, legal basis and any transfer safeguards.] We keep [categories] for [periods or criteria]. You can [change your choice in settings]. To request access or deletion, [contact or link]. [Explain how withdrawal affects information already submitted.]

## Before submitting

Test a release build with synthetic data against a controlled HTTPS receiver. Inspect a launch, a screen change, an offline retry and an opt-out followed by restart. Check that a value put only in a measure's detail object stays out of the upload and that intended metrics still arrive. Compare the payload with proxy logs, stored rows, exports and the store answers. Repeat after changing configuration, SDK versions or providers.
