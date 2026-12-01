import { execFileSync } from 'node:child_process';
import { LAB_INTERVAL_ARG } from './core/metrics/lab/observer.ts';
import { LAB_HOST_ARG } from './core/metrics/lab/support.ts';
import { LAB_SCREEN_ARG } from './core/metrics/lab/state.ts';
import { explainDeviceFailure } from './core/metrics/lab/first-run.ts';
import { CONTRACT_ARG, contractLink } from './native/contract.ts';

/** The slice of the e2e `device` the launch needs (`@e2e-dev/mobile`). */
export type LaunchDevice = {
  openApp(app: string, options?: { relaunch?: boolean; launchArguments?: readonly string[] }): Promise<void>;
  openLink(url: string, options?: { app?: string }): Promise<void>;
  /** e2e's `device.setPermission`; only needed on Android with `permissions`. */
  setPermission?(permission: any, state: 'grant' | 'deny' | 'reset'): Promise<void>;
};

export type LaunchTarget = {
  platform: string;
  appId: string;
  /** adb serial; required on Android so `force-stop` never lands on another attached device. */
  serial?: string;
  /** Injected in tests. */
  adb?: (args: string[]) => void;
  /** The target's `app.permissions` from e2e.config.ts. Android launches by deep link, which e2e does not preset, so perf applies them first. */
  permissions?: Readonly<Record<string, 'grant' | 'deny' | 'reset'>>;
  /** iOS: `http://<mac-ip>:<port>` of the lab sink; the app (built in lab mode) streams CPU/RAM samples there. */
  labHost?: string;
  /** iOS lab: sampler interval (ms) to pass the app; absent = the SDK default. */
  labIntervalMs?: number;
  /** iOS lab: the app disables its idle timer (`perf.environment({ screen: 'awake' })`). Absent = the app leaves it alone. */
  labScreenAwake?: boolean;
};

/**
 * Starts the app fresh with `id` as its mock contract; the in-app interceptor reads it before serving anything.
 *  - iOS: relaunch with the launch argument `-PERF_CONTRACT <id>` (read with `Settings.get`).
 *  - Android: `am force-stop`, then open `perf://contract/<id>` into the app (read with `Linking.getInitialURL()`). A plain
 *    `openApp` would carry no id, and a deep link into a running app would only deliver it to `onNewIntent`.
 */
export async function launchApp(device: LaunchDevice, target: LaunchTarget, id: string): Promise<void> {
  if (target.platform === 'ios') {
    try {
      await device.openApp(target.appId, { relaunch: true, launchArguments: [`-${CONTRACT_ARG}`, id, ...(target.labHost ? [`-${LAB_HOST_ARG}`, target.labHost] : []), ...(target.labHost && target.labIntervalMs ? [`-${LAB_INTERVAL_ARG}`, String(target.labIntervalMs)] : []), ...(target.labHost && target.labScreenAwake ? [`-${LAB_SCREEN_ARG}`, '1'] : [])] });
    } catch (e) {
      const hint = explainDeviceFailure((e as Error).message ?? '');
      if (hint) throw new Error(`${(e as Error).message}\n${hint}`, { cause: e });
      throw e;
    }
    return;
  }
  if (target.platform === 'android') {
    if (!target.serial) throw new Error('launchWithContract: no adb serial for the Android target; pin the device in e2e.config.ts mobile({ device }) or attach one emulator');
    (target.adb ?? ((a) => void execFileSync('adb', a, { stdio: 'ignore' })))(['-s', target.serial, 'shell', 'am', 'force-stop', target.appId]);
    // `openLink` skips e2e's `app.permissions` preset (only `openApp` applies it), and `pm clear` revokes them. Set them while the
    // app is stopped, before the launch: a prompt left to appear mid-measurement would skew the metrics. A failure here fails the test.
    for (const [name, state] of Object.entries(target.permissions ?? {})) {
      if (!device.setPermission) throw new Error(`app.permissions.${name}: this e2e device has no setPermission; upgrade @e2e-dev/mobile`);
      await device.setPermission(name, state);
    }
    await device.openLink(contractLink(id), { app: target.appId });
    return;
  }
  throw new Error(`launchWithContract: unsupported platform '${target.platform}' (ios or android)`);
}

/**
 * `app.clearState()` with the contract: clear the app's data first, then launch with `id`.
 *  - Android: `pm clear` (kills the app and wipes its data) over adb, then the contract launch; no launch without a contract happens.
 *  - iOS: the simulator has no per-app clear outside e2e's own, so `clearState` (the e2e `app.clearState`: clear, then a plain launch)
 *    runs first and the app is relaunched with `-PERF_CONTRACT`. That first launch carries no contract; the relaunch ends it at once.
 */
export async function clearAndLaunchApp(device: LaunchDevice, target: LaunchTarget, id: string, clearState: () => Promise<void>): Promise<void> {
  if (target.platform === 'android') {
    if (!target.serial) throw new Error('launchWithContract: no adb serial for the Android target; pin the device in e2e.config.ts mobile({ device }) or attach one emulator');
    (target.adb ?? ((a) => void execFileSync('adb', a, { stdio: 'ignore' })))(['-s', target.serial, 'shell', 'pm', 'clear', target.appId]);
  } else {
    await clearState();
  }
  await launchApp(device, target, id);
}

/**
 * The e2e `app` for a test body: `open()`, `restart()` and `clearState()` land on the test's contract (a plain launch carries none).
 * Everything else is the real `app`. On a device target `open` takes no path: it launches the pinned app fresh.
 */
export function contractApp<T extends object>(app: T, actions: { launch: () => Promise<void>; clearAndLaunch: () => Promise<void> }): T {
  return new Proxy(app, {
    get(t, k) {
      if (k === 'open' || k === 'restart') return () => actions.launch();
      if (k === 'clearState') return () => actions.clearAndLaunch();
      const v = Reflect.get(t, k);
      return typeof v === 'function' ? v.bind(t) : v;
    },
  });
}
