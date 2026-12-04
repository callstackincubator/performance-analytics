import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bundle } from 'nitro-ui-bundler';
import { hermescPath } from 'nitro-hermes';

const directory = process.argv[2];
await mkdir(directory, { recursive: true });
const input = join(import.meta.dir, 'hermes.ts');
const build = await bundle(input, undefined, { platform: 'android', mode: 'production' });
const [chunk] = build.output;
const source = join(directory, '../benchmark.js');
await writeFile(source, chunk.code + '\nglobalThis.performanceAnalyticsBenchmarkReport;\n');
const bytecode = join(directory, 'benchmark.hbc');
const compiler = Bun.spawn([hermescPath, '-O', '-emit-binary', '-out', bytecode, source]);
process.exitCode = await compiler.exited;
