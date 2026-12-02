import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ListedDevice } from './device.ts';

/**
 * Upfront check of `perfkit-cli run`: the app must already be on every device the run uses, because perfkit-cli never installs it
 * (`perfkit-cli build` builds and installs). A missing app otherwise surfaces mid-run as an unrelated e2e error (a permission grant
 * or the perf:// link failing), so the run stops before e2e starts and says which build command puts it there.
 */

type Exec = (cmd: string, args: string[]) => string;
const realExec: Exec = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 20000 });

export type InstallDeps = {
  exec?: Exec;
  /** Directory holding each simulator's data (`~/Library/Developer/CoreSimulator/Devices`). */
  simulatorsDir?: string;
};

/** True/false when it could be told; undefined when not (a shut-down emulator, a tool that failed): the run then goes ahead. */
export function appInstalled(device: ListedDevice, appId: string, deps: InstallDeps = {}): boolean | undefined {
  const exec = deps.exec ?? realExec;
  try {
    if (device.platform === 'android') {
      if (!device.booted) return undefined; // a shut-down emulator has no serial until e2e boots it
      const serial = device.id ?? device.value;
      // `pm list packages <filter>` exits 0 either way (`pm path` fails for a missing package, which would read as unknown)
      return exec('adb', ['-s', serial, 'shell', 'pm', 'list', 'packages', appId]).split('\n').some((l) => l.trim() === `package:${appId}`);
    }
    if (!device.id) return undefined;
    if (device.kind === 'simulator') return simulatorHasApp(join(deps.simulatorsDir ?? join(homedir(), 'Library/Developer/CoreSimulator/Devices'), device.id), appId, exec);
    return iphoneHasApp(device.id, appId, exec);
  } catch {
    return undefined;
  }
}

/** A simulator's installed apps, read from its data directory, so it works whether the simulator is booted or not. */
function simulatorHasApp(dir: string, appId: string, exec: Exec): boolean | undefined {
  const apps = join(dir, 'data/Containers/Bundle/Application');
  if (!existsSync(dir)) return undefined;
  if (!existsSync(apps)) return false;
  return readdirSync(apps).some((c) => {
    const meta = join(apps, c, '.com.apple.mobile_container_manager.metadata.plist');
    if (!existsSync(meta)) return false;
    try {
      return exec('plutil', ['-extract', 'MCMMetadataIdentifier', 'raw', meta]).trim() === appId;
    } catch {
      return false;
    }
  });
}

function iphoneHasApp(udid: string, appId: string, exec: Exec): boolean | undefined {
  const dir = mkdtempSync(join(tmpdir(), 'perfkit-apps-'));
  try {
    const out = join(dir, 'apps.json');
    exec('xcrun', ['devicectl', 'device', 'info', 'apps', '--device', udid, '--bundle-id', appId, '--json-output', out]);
    const apps = (JSON.parse(readFileSync(out, 'utf8')).result?.apps ?? []) as { bundleIdentifier?: string }[];
    return apps.some((a) => a.bundleIdentifier === appId);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The command that builds the perf app and installs it on `device`. */
export function buildCommandFor(device: ListedDevice, opts: { customBuild: boolean }): string {
  const handle = device.platform === 'android' ? (device.booted ? (device.id ?? device.value) : device.value) : (device.id ?? device.value);
  if (opts.customBuild) return `perfkit-cli build ${device.platform}`;
  return `perfkit-cli build ${device.platform} --device ${shellArg(handle)}`;
}

const shellArg = (s: string) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

export function missingAppMessage(missing: readonly { device: ListedDevice; appId: string }[], opts: { customBuild: (platform: 'ios' | 'android') => boolean }): string {
  const lines = missing.map(({ device, appId }) => {
    const what = device.kind === 'device' ? 'phone' : device.kind;
    const name = device.name ?? device.label;
    const cmd = buildCommandFor(device, { customBuild: opts.customBuild(device.platform) });
    return `  - ${appId} is not installed on ${name} (${what}${device.id && device.id !== name ? `, ${device.id}` : ''}). Build and install it there:\n      ${cmd}`;
  });
  const custom = missing.some(({ device }) => opts.customBuild(device.platform)) ? '\n  (perf.config.ts sets its own build command: make it install on that device.)' : '';
  return `perfkit-cli run: the perf build is missing on ${missing.length === 1 ? 'the device this run uses' : 'devices this run uses'}:\n${lines.join('\n')}${custom}`;
}

/**
 * The devices a run uses: each group's device (`run --device`), and the e2e config's device per platform for a group without one
 * (`configured`, the platforms the run's targets drive). A device that cannot be found is left out: the run reports it itself.
 */
export function devicesInRun(
  list: readonly ListedDevice[],
  groups: readonly { device?: string }[],
  configured: Partial<Record<'ios' | 'android', string>>,
  find: (list: readonly ListedDevice[], name: string) => ListedDevice | undefined,
): ListedDevice[] {
  const out = new Map<string, ListedDevice>();
  const add = (d: ListedDevice | undefined) => d && out.set(`${d.platform}:${d.id ?? d.value}`, d);
  for (const g of groups) {
    if (g.device) add(find(list, g.device));
    else for (const name of Object.values(configured)) if (name) add(find(list, name));
  }
  return [...out.values()];
}
