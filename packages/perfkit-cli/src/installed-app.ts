/**
 * Running contracts against an app the caller installed itself. `perfkit-cli run --device` would look for this project's own build and
 * install that; `compare` and a test package bring their apps, so they point the e2e config at the device instead.
 */
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { overrideDevice } from './device-switch.ts';
import { DEVICE_OVERRIDE_ENV } from './e2e-config.ts';
import { RunChildError, type resolveDevice } from './run-child.ts';

/** A `--config` next to e2e.config.ts (its relative imports keep working), named so `init`'s .gitignore covers it. */
const CONFIG_FILE = 'e2e.perf-device-compare.config.ts';

export type InstalledAppRun = { args: string[]; env: NodeJS.ProcessEnv; remove: () => void };

/** What to add to `perfkit-cli run` to measure the app on `device`, whatever device `configText` (the project's e2e config) names. */
export function runInstalledApp(root: string, configText: string, { device, value }: Awaited<ReturnType<typeof resolveDevice>>): InstalledAppRun {
  const text = overrideDevice(configText, device.platform, value);
  if (text === undefined) throw new RunChildError(`e2e.config.ts has no mobile({ platform: '${device.platform}' }) target to point at '${value}'`);
  const config = join(root, CONFIG_FILE);
  writeFileSync(config, text);
  return { args: ['--config', config], env: { [DEVICE_OVERRIDE_ENV]: `${device.platform}:${device.name}` }, remove: () => rmSync(config, { force: true }) };
}
