import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';

/**
 * The app's own ids, read from the project's sources (no build, no tooling): the iOS bundle id from the Xcode project's app target
 * and the Android applicationId from `android/app/build.gradle(.kts)`. Native folders win (a bare app, or a prebuilt Expo app); without
 * them, Expo's `app.json` (`expo.ios.bundleIdentifier`, `expo.android.package`). A platform is missing when its id cannot be read
 * as a literal (e.g. a dynamic `app.config.ts`, or a build setting that refers to another one we cannot resolve).
 */
export function projectAppIds(root: string): { ios?: string; android?: string } {
  const expo = expoAppIds(root);
  const ios = iosBundleId(root) ?? expo.ios;
  const android = androidApplicationId(root) ?? expo.android;
  return { ...(ios && { ios }), ...(android && { android }) };
}

/** PRODUCT_BUNDLE_IDENTIFIER of the app target in `ios/*.xcodeproj` (test targets skipped), with `$(PRODUCT_NAME…)` resolved. */
export function iosBundleId(root: string): string | undefined {
  const ios = join(root, 'ios');
  let projects: string[] = [];
  try {
    projects = readdirSync(ios).filter((f) => f.endsWith('.xcodeproj') && f !== 'Pods.xcodeproj');
  } catch {
    return undefined;
  }
  for (const proj of projects) {
    const file = join(ios, proj, 'project.pbxproj');
    if (!existsSync(file)) continue;
    const text = readFileSync(file, 'utf8');
    for (const block of text.matchAll(/buildSettings\s*=\s*\{([\s\S]*?)\n\s*\};/g)) {
      const settings = block[1];
      if (/\b(TEST_HOST|BUNDLE_LOADER|TEST_TARGET_NAME)\s*=/.test(settings)) continue;
      const raw = setting(settings, 'PRODUCT_BUNDLE_IDENTIFIER');
      if (!raw) continue;
      const product = setting(settings, 'PRODUCT_NAME');
      const name = !product || /\$[({]TARGET_NAME[)}]/.test(product) ? basename(proj, '.xcodeproj') : product;
      const id = raw
        .replace(/\$[({]PRODUCT_NAME:rfc1034identifier[)}]/g, name.replace(/[^A-Za-z0-9.-]/g, '-'))
        .replace(/\$[({]PRODUCT_NAME[)}]/g, name);
      if (!id.includes('$') && !/Tests$/.test(id)) return id;
    }
  }
  return undefined;
}

/** `applicationId` (else `namespace`) of `android/app/build.gradle` or `build.gradle.kts`, when it is a literal string. */
export function androidApplicationId(root: string): string | undefined {
  for (const f of ['build.gradle', 'build.gradle.kts']) {
    const file = join(root, 'android', 'app', f);
    if (!existsSync(file)) continue;
    const text = readFileSync(file, 'utf8');
    const id = /\bapplicationId\s*(?:=\s*)?["']([^"'$]+)["']/.exec(text)?.[1] ?? /\bnamespace\s*(?:=\s*)?["']([^"'$]+)["']/.exec(text)?.[1];
    if (id) return id;
  }
  return undefined;
}

function expoAppIds(root: string): { ios?: string; android?: string } {
  try {
    const expo = JSON.parse(readFileSync(join(root, 'app.json'), 'utf8')).expo ?? {};
    const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
    return { ios: str(expo.ios?.bundleIdentifier), android: str(expo.android?.package) };
  } catch {
    return {};
  }
}

const setting = (settings: string, key: string) => new RegExp(`\\b${key}\\s*=\\s*"?([^";\\n]+?)"?\\s*;`).exec(settings)?.[1]?.trim();
