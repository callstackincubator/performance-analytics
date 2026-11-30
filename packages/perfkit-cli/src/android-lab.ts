import { execFileSync } from 'node:child_process';

/** Device-side port of the lab sink's `adb reverse`; the Android SDK dials `http://127.0.0.1:<this>` (LabMode.LAB_DEVICE_PORT). */
export const ANDROID_LAB_PORT = 38917;

type Adb = (args: string[]) => void;
const defaultAdb: Adb = (args) => void execFileSync('adb', args, { stdio: 'ignore' });

export const reverseArgs = (serial: string, hostPort: number): string[] => ['-s', serial, 'reverse', `tcp:${ANDROID_LAB_PORT}`, `tcp:${hostPort}`];
export const unreverseArgs = (serial: string): string[] => ['-s', serial, 'reverse', '--remove', `tcp:${ANDROID_LAB_PORT}`];

/** Maps the device's lab port to the host sink, so the app reaches the Mac over USB with no network. Returns the undo. */
export function reverseLabSink(serial: string, hostPort: number, adb: Adb = defaultAdb): () => void {
  adb(reverseArgs(serial, hostPort));
  return () => {
    try {
      adb(unreverseArgs(serial));
    } catch {
      // device gone: nothing left to undo
    }
  };
}
