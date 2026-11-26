// Compiles src/ to dist/ (ESM + .d.ts) and copies the files tsc does not emit.
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const pkg = join(dirname(fileURLToPath(import.meta.url)), '..');
const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');
rmSync(join(pkg, 'dist'), { recursive: true, force: true });
const r = spawnSync(process.execPath, [tsc, '-p', join(pkg, 'tsconfig.build.json')], { stdio: 'inherit', cwd: pkg });
if (r.status !== 0) process.exit(r.status ?? 1);
// The sandbox spawns this plain-JS file in a locked child process; it must sit next to dist/sandbox.js.
copyFileSync(join(pkg, 'src/sandbox-worker.mjs'), join(pkg, 'dist/sandbox-worker.mjs'));
// The Babel plugin is plain CommonJS (babel.config.js require()s it).
copyFileSync(join(pkg, 'src/babel.cjs'), join(pkg, 'dist/babel.cjs'));
chmodSync(join(pkg, 'dist/cli.js'), 0o755);

// tsc rewrites relative `.ts` specifiers in the JS but leaves them in the .d.ts; point those at `.js` too.
const rewriteDts = (dir) => {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const f = join(dir, e.name);
    if (e.isDirectory()) rewriteDts(f);
    else if (e.name.endsWith('.d.ts')) {
      const text = readFileSync(f, 'utf8');
      const out = text.replace(/(from\s+|import\()(['"])(\.\.?\/[^'"]+)\.ts\2/g, '$1$2$3.js$2');
      if (out !== text) writeFileSync(f, out);
    }
  }
};
rewriteDts(join(pkg, 'dist'));
