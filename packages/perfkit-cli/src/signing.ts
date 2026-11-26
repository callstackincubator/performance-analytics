import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * iOS CPU and memory come from debugserver, which can only attach to an app signed with the `get-task-allow`
 * entitlement (a *development* profile). A Distribution or Ad Hoc build, or a build without a profile, runs but cannot be
 * attached, so every CPU/RAM value would be n/a. `perfkit-cli build ios --device <iPhone>` checks the built `.app` and fails early.
 */

/** True when the entitlements plist (XML, as `codesign -d --entitlements - --xml` prints it) has `get-task-allow` set to true. */
export function hasGetTaskAllow(entitlementsXml: string): boolean {
  return /<key>\s*get-task-allow\s*<\/key>\s*<true\s*\/>/.test(entitlementsXml);
}

export type CodesignRunner = (appPath: string) => { status: number | null; stdout: string; stderr: string };

const realCodesign: CodesignRunner = (appPath) => {
  const r = spawnSync('codesign', ['-d', '--entitlements', '-', '--xml', appPath], { encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
};

export const SIGNING_HELP = `A perf run on a real iPhone needs a development-signed build (entitlement get-task-allow = true), because CPU and memory are read by attaching debugserver to the app. Fix:
  1. Open the .xcworkspace in Xcode, select the app target > Signing & Capabilities.
  2. Tick "Automatically manage signing" and pick your Apple developer Team (a free personal team works).
  3. Rebuild with: perfkit-cli build ios --device <iPhone name or UDID>
If you override the build with perf.config.ts, sign for development (xcodebuild ... CODE_SIGN_STYLE=Automatic DEVELOPMENT_TEAM=<team id> and a profile of type iOS App Development, not Ad Hoc or App Store).`;

/** Returns undefined when the app is development-signed, else a message that says what is wrong and how to fix it. */
export function checkGetTaskAllow(appPath: string, codesign: CodesignRunner = realCodesign): string | undefined {
  const r = codesign(appPath);
  if (r.status !== 0) {
    return `perfkit-cli build: could not read the signature of ${appPath}: ${r.stderr.trim() || `codesign exited ${r.status}`}\nThe app is probably not signed.\n${SIGNING_HELP}`;
  }
  if (!hasGetTaskAllow(r.stdout)) {
    return `perfkit-cli build: ${appPath} is signed without get-task-allow (a distribution or ad hoc profile), so CPU and memory cannot be measured on the iPhone.\n${SIGNING_HELP}`;
  }
  return undefined;
}

function newestApp(dir: string, name?: string, accept?: (app: string) => boolean): { path: string; mtime: number } | undefined {
  if (!existsSync(dir)) return undefined;
  let best: { path: string; mtime: number } | undefined;
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.app') || (name && f !== name)) continue;
    const p = join(dir, f);
    if (accept && !accept(p)) continue;
    const mtime = statSync(p).mtimeMs;
    if (!best || mtime > best.mtime) best = { path: p, mtime };
  }
  return best;
}

/**
 * The `.app` a Release device build just produced: the newest `*.app` in `<ios>/build/Build/Products/Release-iphoneos`,
 * else in the Xcode DerivedData folders. `since` (epoch ms) ignores apps older than the build. DerivedData holds every project's
 * builds, so pass `accept` (e.g. a bundle id check) to skip other projects' apps instead of returning the newest of them.
 */
export function findDeviceApp(root: string, since = 0, derivedData = join(homedir(), 'Library/Developer/Xcode/DerivedData'), accept?: (app: string) => boolean): string | undefined {
  const candidates = [join(root, 'ios/build/Build/Products/Release-iphoneos'), join(root, 'build/Build/Products/Release-iphoneos')];
  if (existsSync(derivedData)) for (const d of readdirSync(derivedData)) candidates.push(join(derivedData, d, 'Build/Products/Release-iphoneos'));
  let best: { path: string; mtime: number } | undefined;
  for (const dir of candidates) {
    const a = newestApp(dir, undefined, accept);
    if (a && a.mtime >= since && (!best || a.mtime > best.mtime)) best = a;
  }
  return best?.path;
}
