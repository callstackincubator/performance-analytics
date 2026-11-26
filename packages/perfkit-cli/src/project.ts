import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join, relative } from 'node:path';

/** Project root = nearest ancestor of cwd holding e2e.config.ts (e2e runs from there). */
export function projectRoot(from = process.cwd()): string {
  let dir = from;
  for (;;) {
    if (existsSync(join(dir, 'e2e.config.ts')) || existsSync(join(dir, 'e2e.config.mts'))) return dir;
    const up = join(dir, '..');
    if (up === dir) return from;
    dir = up;
  }
}

export function listFiles(dir: string, exts = ['.ts', '.tsx']): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...listFiles(full, exts));
    else if (exts.some((e) => name.endsWith(e))) out.push(full);
  }
  return out;
}

export function rel(root: string, file: string): string {
  return relative(root, file);
}

/**
 * Source of `type X = {...}` / `interface X {...}` found under `src/`, plus the other
 * declarations in the same file it mentions (nested shapes). Throws when X is not found.
 */
export function resolveTypeSource(root: string, name: string, dirs = ['src']): { source: string; file: string } {
  const declRe = new RegExp(`(?:export\\s+)?(?:type|interface)\\s+${name}\\b`);
  for (const dir of dirs) {
    for (const file of listFiles(join(root, dir))) {
      const text = readFileSync(file, 'utf8');
      if (!declRe.test(text)) continue;
      const decls = declarations(stripComments(text));
      const main = decls.find((d) => d.name === name);
      if (!main) continue;
      const parts = [main.text];
      for (const d of decls) {
        if (d.name !== name && new RegExp(`\\b${d.name}\\b`).test(main.text)) parts.push(d.text);
      }
      return { source: parts.map(normalizeSource).join('\n'), file: rel(root, file) };
    }
  }
  throw new Error(`mock.generate('${name}'): no "type ${name}" or "interface ${name}" found under ${dirs.join(', ')}`);
}

function declarations(text: string): { name: string; text: string }[] {
  const out: { name: string; text: string }[] = [];
  const re = /^(?:export\s+)?(?:type|interface)\s+(\w+)/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    let i = text.indexOf('{', m.index);
    const semi = text.indexOf(';', m.index);
    if (i === -1 || (semi !== -1 && semi < i && !text.slice(m.index, semi).includes('{'))) {
      out.push({ name: m[1], text: text.slice(m.index, semi + 1) });
      continue;
    }
    let depth = 0;
    let end = i;
    for (; end < text.length; end++) {
      if (text[end] === '{') depth++;
      else if (text[end] === '}' && --depth === 0) break;
    }
    // swallow a trailing `[]`/`;` of a type alias
    let stop = end + 1;
    while (stop < text.length && /[\[\];\s|]/.test(text[stop]) && text[stop] !== '\n') stop++;
    out.push({ name: m[1], text: text.slice(m.index, stop).trimEnd() });
  }
  return out;
}

/** Removes // and /* *\/ comments (string- and template-literal-aware) so comment-only edits don't change a hash. */
export function stripComments(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; ) {
    const c = text[i];
    const n = text[i + 1];
    if (c === '/' && n === '/') {
      while (i < text.length && text[i] !== '\n') i++;
    } else if (c === '/' && n === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end === -1 ? text.length : end + 2;
      out += ' ';
    } else if (c === '"' || c === "'" || c === '`') {
      let j = i + 1;
      while (j < text.length && text[j] !== c) j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/** Comments gone, all whitespace runs collapsed: formatting-only edits don't change a hash either. */
export function normalizeSource(text: string): string {
  return stripComments(text).replace(/\s+/g, ' ').replace(/\s*([{}();,:|&=<>\[\]?])\s*/g, '$1').replace(/;}/g, '}').trim();
}

/** Normalised text of every `type`/`interface` declaration in `text` (what the model needs from a contract file). */
export function typeDeclarations(text: string): string {
  return declarations(stripComments(text))
    .map((d) => normalizeSource(d.text))
    .join('\n');
}

/** API contract files reduced to their type/interface declarations, as context (and hash input) for `mock.describe`. */
export function contractsContext(root: string, dirs = ['src/api']): { text: string; files: string[] } {
  const files = dirs.flatMap((d) => listFiles(join(root, d)).filter((f) => !f.includes('/mocking/')));
  const parts = files
    .map((f) => ({ file: rel(root, f), types: typeDeclarations(readFileSync(f, 'utf8')) }))
    .filter((p) => p.types);
  return {
    files: parts.map((p) => p.file),
    text: parts.map((p) => `// ${p.file}\n${p.types}`).join('\n\n'),
  };
}

/**
 * Where agent-device keeps its daemon, sessions and runner leases for perfkit-cli runs of the project at `root` (`AGENT_DEVICE_STATE_DIR`;
 * each directory runs its own daemon). Without it every tool shares `~/.agent-device`, so another session's daemon, `session list`
 * or device lease leaks into the run. Per project, short enough for socket paths, outside the repo.
 */
export function agentDeviceStateDir(root: string, home: string = homedir()): string {
  return join(home, '.perfkit', 'agent-device', createHash('sha256').update(root).digest('hex').slice(0, 8));
}

/** Gives this process (and every child: `e2e run`, `agent-device`) its own agent-device state dir; an explicit `AGENT_DEVICE_STATE_DIR` wins. */
export function useOwnAgentDeviceState(root: string, env: NodeJS.ProcessEnv = process.env): void {
  if (!env.AGENT_DEVICE_STATE_DIR) env.AGENT_DEVICE_STATE_DIR = agentDeviceStateDir(root);
}

/**
 * Stops the agent-device daemon of this project's state dir once a run is over, so the next run starts one with its own environment
 * (a leftover daemon keeps the signing/env it started with). Best effort and quiet: nothing happens when no daemon is running.
 * `run` is injectable for tests; it receives the command line and returns nothing.
 */
export function stopAgentDevice(
  stateDir: string,
  run: (cmd: string, args: string[]) => void = (cmd, args) => { spawnSync(cmd, args, { stdio: 'ignore', timeout: 30_000 }); },
): boolean {
  if (!existsSync(join(stateDir, 'daemon.json'))) return false;
  try {
    run('npx', ['--no-install', 'agent-device', 'daemon', 'stop', '--state-dir', stateDir]);
    return true;
  } catch {
    return false;
  }
}
