/**
 * What `compare` and `budget capture` share: spawn a `perfkit-cli` subcommand as a child with its output in a log file, read the reports it
 * wrote, and resolve the one device a command measures on.
 */
import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import type { CompareDevice } from './compare-device.ts';
import { listDevices } from './device.ts';
import { findDevice } from './device-switch.ts';
import { readConfiguredDevices } from './e2e-config.ts';
import type { PerfReport } from './report.ts';

/** A device or child-process problem that stops the command (it exits 2 for compare, 1 for capture). */
export class RunChildError extends Error {}

/**
 * The CLI to spawn: this one, or its copy inside the base worktree for base steps. The base's contracts import `perfkit-cli` from the base's
 * own node_modules, so the process that loads them must be that same copy; two module instances would not share the contract registry.
 */
const cliArgv = (inWorktree?: { head: string; base: string }): string[] => {
  const self = realpathSync(process.argv[1]);
  const rel = inWorktree ? relative(realpathSync(inWorktree.head), self) : '';
  const path = inWorktree && !rel.startsWith('..') && existsSync(join(inWorktree.base, rel)) ? join(inWorktree.base, rel) : process.argv[1];
  return [process.execPath, ...process.execArgv, path];
};

/** Runs a perfkit-cli subcommand as a child, its output in `logFile`. Resolves with the exit status. */
export function runCli(args: string[], opts: { cwd: string; env?: NodeJS.ProcessEnv; logFile: string; worktree?: { head: string; base: string } }): Promise<number> {
  mkdirSync(dirname(opts.logFile), { recursive: true });
  const fd = openSync(opts.logFile, 'w');
  const [cmd, ...pre] = cliArgv(opts.worktree);
  return new Promise((done) => {
    const child = spawn(cmd, [...pre, ...args], { cwd: opts.cwd, env: { ...process.env, ...opts.env }, stdio: ['ignore', fd, fd] });
    child.on('error', () => done(1));
    child.on('exit', (code) => {
      closeSync(fd);
      done(code ?? 1);
    });
  });
}

export const tail = (file: string, lines = 25): string => {
  try {
    return readFileSync(file, 'utf8').split('\n').slice(-lines).join('\n');
  } catch {
    return '';
  }
};

export function readReports(dir: string): PerfReport[] {
  try {
    return readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')) as PerfReport);
  } catch {
    return [];
  }
}

export async function resolveDevice(root: string, platform: 'ios' | 'android', wanted: string | undefined): Promise<{ device: CompareDevice; value: string }> {
  const want = wanted ?? readConfiguredDevices(root)[platform];
  const list = (await listDevices(root, true)).filter((d) => d.platform === platform);
  if (!want) throw new RunChildError(`no ${platform} device: pass --device <name|UDID|serial> (or set mobile({ device }) in e2e.config.ts)`);
  const hit = findDevice(list, want);
  if (!hit) throw new RunChildError(`no ${platform} device '${want}' (a name, UDID, adb serial or AVD name; exact). Available: ${list.map((d) => d.label).join(', ') || 'none found'}`);
  if (!hit.booted) throw new RunChildError(`'${want}' is not running; boot it first (builds are installed on a running device)`);
  const id = platform === 'android' ? (hit.id ?? hit.value) : hit.id;
  if (!id) throw new RunChildError(`could not tell the id of '${want}'; pass its UDID`);
  return { device: { platform, kind: hit.kind, id, name: hit.name ?? hit.value }, value: hit.kind === 'device' ? hit.value : (wanted ?? hit.value) };
}

