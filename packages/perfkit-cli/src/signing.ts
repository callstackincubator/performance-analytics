import { existsSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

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
