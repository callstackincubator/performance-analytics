// Runs INSIDE the locked-down child (see sandbox.ts). Plain JS: no TypeScript stripping, no imports beyond node:vm.
// Input on stdin: {"generator","items","seed"}. Output on stdout: JSON array. Anything else exits non-zero.
import vm from 'node:vm';

const chunks = [];
for await (const c of process.stdin) chunks.push(c);
const { generator, items, seed } = JSON.parse(Buffer.concat(chunks).toString('utf8'));

// mulberry32 — must stay identical to rng.ts (fixtures are byte-compared against stored data).
function rngFrom(s) {
  let a = s >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rng = rngFrom(seed);
const math = Object.create(Math);
math.random = rng;
const sandbox = { rng, Math: math, Date, out: [], items };

// Defence in depth: even if the vm is escaped, remove the obvious routes to builtins (net, fs, ...).
for (const k of ['getBuiltinModule', 'binding', '_linkedBinding', 'dlopen', 'openStdin', 'kill', 'abort', 'reallyExit', 'chdir']) {
  try { delete process[k]; } catch {}
}

vm.createContext(sandbox, { codeGeneration: { strings: false, wasm: false } });
vm.runInContext(`const gen = (${generator}); for (let i = 0; i < items; i++) out.push(gen(i, rng));`, sandbox, { timeout: 4000 });
process.stdout.write(JSON.stringify(sandbox.out));
