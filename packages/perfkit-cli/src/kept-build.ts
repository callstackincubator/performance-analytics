/**
 * The copy `perfkit-cli build` keeps of the app it built, and what `perfkit-cli run --device <X>` does with it.
 *
 * A Release build does not depend on the phone it was installed on (the same APK installs on any arm64 phone, a simulator `.app` on any
 * simulator), so switching the device for a run must not need a rebuild. `build` keeps the installed app next to the build manifest
 * (`.perf/build/<platform>/`) and records it in `builds.<platform>` of `.perf/build-manifest.json`, with the tests the build bundled and
 * the devices it is installed on. `run --device X` then decides from that record (`decideRunDevice`): run as it is, install the kept copy
 * first, or stop with the reason and the exact command that fixes it. Pure decision + messages here; the I/O is injected (`prepareRunDevice`).
 */
import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import type { ListedDevice } from './device.ts';
import { buildCommandFor } from './app-installed.ts';
import { captureBuilt, captureInstalled, installArtifact, artifactExists, type Artifact, type CompareDevice } from './compare-device.ts';
import { mocksProblem, readManifest, unbundledProblem, writeBuildRecord, type BuildManifest, type BuildRecord, type ContractTest, type ManifestTest } from './manifest.ts';

type Platform = 'ios' | 'android';

/** Where the kept copy of a platform's build lives, beside `.perf/build-manifest.json`. */
export const keptDir = (root: string, platform: Platform): string => join(root, '.perf', 'build', platform);

const newBuildId = (builtAt: string, tests: readonly ManifestTest[]): string => createHash('sha256').update(JSON.stringify([builtAt, tests])).digest('hex').slice(0, 12);

/**
 * After a successful `perfkit-cli build`: keeps a copy of the app it made and records the build. A copy that cannot be saved
 * (several phones, a custom build command that installs elsewhere) is not a failed build: the record says why, and `run --device` repeats it.
 * Returns the record.
 */
export function keepBuild(
  o: { root: string; platform: Platform; /** Where it was installed; undefined: built without a device (Android), so the copy comes from Gradle's outputs. */ device: CompareDevice | undefined; appId: string; since: number; tests: ManifestTest[]; filters: string[]; now?: Date },
  deps: { capture?: typeof captureInstalled; captureBuilt?: typeof captureBuilt; write?: typeof writeBuildRecord } = {},
): BuildRecord {
  const builtAt = (o.now ?? new Date()).toISOString();
  const record: BuildRecord = { id: newBuildId(builtAt, o.tests), builtAt, appId: o.appId, deviceKind: o.device?.kind ?? 'device', tests: o.tests, filters: o.filters, installedOn: o.device ? [o.device.id] : [] };
  try {
    const dir = keptDir(o.root, o.platform);
    const art = o.device ? (deps.capture ?? captureInstalled)(o.device, o.appId, dir, o.since) : (deps.captureBuilt ?? captureBuilt)(join(o.root, 'android'), o.appId, dir);
    record.kept = art.paths.map((p) => relative(o.root, p));
  } catch (e) {
    rmSync(keptDir(o.root, o.platform), { recursive: true, force: true });
    record.keptError = (e as Error).message.split('\n')[0];
  }
  (deps.write ?? writeBuildRecord)(o.root, o.platform, record);
  return record;
}

/** Another app now sits where `device` had this project's build: the next `run --device` there must install the kept copy again. */
export function forgetInstalled(root: string, platform: Platform, deviceId: string): void {
  const record = readManifest(root)?.builds?.[platform];
  if (record?.installedOn.includes(deviceId)) writeBuildRecord(root, platform, { ...record, installedOn: record.installedOn.filter((id) => id !== deviceId) });
}

export type RunDevice = { platform: Platform; kind: 'simulator' | 'emulator' | 'device'; id: string; name: string };

export type RunDeviceInput = {
  device: RunDevice;
  record: BuildRecord | undefined;
  /** Whether the app is on the device: undefined when it could not be told. */
  installed: boolean | undefined;
  /** The kept copy exists on disk. */
  keptExists: boolean;
  /** `rebuild`-worthy differences between the contracts and what the build bundled (see `contractsProblem`), if any. */
  contractsProblem?: string;
  /** The command that builds and installs for this device (`perfkit-cli build ios --device X`). */
  buildCommand: string;
};

export type RunDevicePlan = { action: 'run' } | { action: 'install'; why: 'missing' | 'stale' } | { action: 'error'; message: string };

const phoneKind = (k: RunDevice['kind']) => (k === 'device' ? 'phone' : k);

/**
 * What `perfkit-cli run --device X` does about the app on X:
 * - no build record, or a build whose contracts changed → error (rebuild)
 * - X has this build (recorded when `build` or this command put it there, and the app is still installed) → run
 * - otherwise the kept copy is installed first ('missing': app not on X; 'stale': something else is there), unless there is none → error
 */
export function decideRunDevice(i: RunDeviceInput): RunDevicePlan {
  const { device, record } = i;
  const where = `${device.name} (${phoneKind(device.kind)}${device.id !== device.name ? `, ${device.id}` : ''})`;
  const fail = (reason: string): RunDevicePlan => ({ action: 'error', message: `perfkit-cli run --device ${device.name}: ${reason}\n  ${i.buildCommand}` });
  if (!record) return fail(`there is no perf build of the ${device.platform} app (no build record in .perf/build-manifest.json), so nothing can be installed on ${where}. Build once:`);
  if (i.contractsProblem) {
    return fail(`rebuild: contracts changed since the build of ${record.builtAt}.\n${i.contractsProblem.split('\n').map((l) => `  ${l}`).join('\n')}\nThe kept build no longer matches them. Rebuild (it also refreshes the kept copy):`);
  }
  if (record.installedOn.includes(device.id) && i.installed !== false) return { action: 'run' };
  if (!record.kept?.length || !i.keptExists) {
    return fail(`no copy of the ${device.platform} build was kept${record.keptError ? ` (${record.keptError})` : ''}, so it cannot be installed on ${where}${i.installed ? ' (the app there is not known to be this build)' : ''}. Build for this device:`);
  }
  if (device.platform === 'ios' && (record.deviceKind === 'device') !== (device.kind === 'device')) {
    return fail(`the kept build is for ${record.deviceKind === 'device' ? 'a phone' : 'a simulator'} and ${where} is ${device.kind === 'device' ? 'a phone' : 'a simulator'}: an iOS ${record.deviceKind === 'device' ? 'phone' : 'simulator'} build does not run on the other. Build for this device:`);
  }
  return { action: 'install', why: i.installed === false ? 'missing' : 'stale' };
}

/** The contracts against what a build bundled: undefined when it still matches (same checks as a plain `run`, against this build's own record). */
export function contractsProblem(root: string, selected: readonly ContractTest[], record: Pick<BuildRecord, 'tests' | 'filters' | 'builtAt'>): string | undefined {
  const manifest: BuildManifest = { version: 1, builtAt: record.builtAt, tests: record.tests, filters: record.filters };
  return unbundledProblem(selected.map((t) => t.title), manifest) ?? mocksProblem(root, selected, manifest);
}

/** What went wrong installing the kept build, in words that say what to do. */
export function installFailureMessage(device: RunDevice, buildCommand: string, raw: string): string {
  const first = raw.split('\n').slice(0, 3).join('\n').trim();
  const rebuild = `Rebuild for this ${device.kind === 'device' ? 'phone' : device.platform === 'ios' ? 'simulator' : 'device'}:\n  ${buildCommand}`;
  if (device.platform === 'ios' && device.kind === 'device') {
    return `perfkit-cli run --device ${device.name}: could not install the kept build on this phone: rebuild for this phone. The kept app is signed for the phone it was built for; a build made for another phone (or another team) is refused.\n${rebuild}\n(installer said: ${first})`;
  }
  if (device.platform === 'android' && /NO_MATCHING_ABIS|INSTALL_FAILED_(OLDER_SDK|CPU_ABI)/.test(raw)) {
    return `perfkit-cli run --device ${device.name}: the kept build does not fit this device (its CPU or Android version differs from the one it was built for): rebuild for it.\n${rebuild}\n(installer said: ${first})`;
  }
  return `perfkit-cli run --device ${device.name}: installing the kept build failed.\n${rebuild}\n(installer said: ${first})`;
}

export type PrepareDeps = {
  root: string;
  appInstalled: (device: RunDevice, appId: string) => boolean | undefined;
  artifactExists?: (a: Artifact) => boolean;
  install?: typeof installArtifact;
  writeRecord?: typeof writeBuildRecord;
  log: (message: string) => void;
};

/**
 * Makes sure `device` has the right perf build before a run: logs what it does, installs the kept copy when needed. Returns an error
 * message when the run must not start (decision or install failed), undefined when it can.
 */
export function prepareRunDevice(
  o: { device: RunDevice; listed: ListedDevice; record: BuildRecord | undefined; contractsProblem?: string; customBuild: boolean },
  deps: PrepareDeps,
): string | undefined {
  const { device, record } = o;
  const buildCommand = buildCommandFor(o.listed, { customBuild: o.customBuild });
  const paths = record?.kept?.map((p) => resolve(deps.root, p)) ?? [];
  const exists = deps.artifactExists ?? artifactExists;
  const plan = decideRunDevice({
    device,
    record,
    installed: record ? deps.appInstalled(device, record.appId) : undefined,
    keptExists: paths.length > 0 && exists({ platform: device.platform, paths }),
    contractsProblem: o.contractsProblem,
    buildCommand,
  });
  if (plan.action === 'error') return plan.message;
  if (plan.action === 'run') {
    deps.log(`perfkit-cli run: ${device.name} already has the perf build from ${record!.builtAt}; running without installing.`);
    return undefined;
  }
  deps.log(`perfkit-cli run: ${plan.why === 'missing' ? `${record!.appId} is not installed on ${device.name}` : `${device.name} has an app that is not this project's last perf build`}; installing the kept ${device.platform} build (${record!.builtAt}) without rebuilding…`);
  try {
    (deps.install ?? installArtifact)(device, record!.appId, { platform: device.platform, paths });
  } catch (e) {
    return installFailureMessage(device, buildCommand, (e as Error).message);
  }
  (deps.writeRecord ?? writeBuildRecord)(deps.root, device.platform, { ...record!, installedOn: [...new Set([...record!.installedOn, device.id])] });
  deps.log(`perfkit-cli run: installed on ${device.name}.`);
  return undefined;
}
