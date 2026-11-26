import { fileURLToPath } from 'node:url';

/** Prebuilt helpers live in packages/perfkit-cli/native (src/core/metrics/ and dist/core/metrics/ are both three levels below it). */
export const nativeRoot = new URL('../../../native/', import.meta.url);
export const nativePath = (rel: string): string => fileURLToPath(new URL(rel, nativeRoot));

/**
 * The helpers embed mobile-dev's Sentry client, which only starts when MOBILE_DEV_TELEMETRY is not "off" and a release,
 * user and session are supplied. We never supply them and always set the switch to "off", so perfkit-cli never reports to
 * mobile-dev's project.
 */
export const TELEMETRY_OFF = { MOBILE_DEV_TELEMETRY: 'off' } as const;
export const helperEnv = (): NodeJS.ProcessEnv => ({ ...process.env, ...TELEMETRY_OFF });

/** `MOBILE_DEV_TELEMETRY=off exec '<binary>' 'arg'…` for a command run through `adb shell`. */
export function androidCommand(binary: string, args: string[] = []): string {
  const quote = (v: string) => `'${v.replace(/'/g, `'\\''`)}'`;
  return `MOBILE_DEV_TELEMETRY=off exec ${quote(binary)} ${args.map(quote).join(' ')}`.trimEnd();
}
