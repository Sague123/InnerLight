#!/usr/bin/env node
/**
 * Запуск TS-скриптов прототипа без новых зависимостей: esbuild (уже в devDependencies проекта) собирает
 * скрипт в .cache/, затем Node его выполняет.   node experiments/stage25-distortion/run.mjs report [аргументы]
 */
import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const name = process.argv[2];
if (!name) { console.error('usage: node run.mjs <script> [args]  (scripts/<script>.ts)'); process.exit(2); }
const outDir = path.join(here, '.cache');
mkdirSync(outDir, { recursive: true });
const outfile = path.join(outDir, `${name}.mjs`);
await build({
  entryPoints: [path.join(here, 'scripts', `${name}.ts`)], outfile, bundle: true, platform: 'node', format: 'esm',
  target: 'node22', external: ['playwright-core'], logLevel: 'warning', sourcemap: 'inline',
});
const r = spawnSync(process.execPath, ['--enable-source-maps', outfile, ...process.argv.slice(3)], { stdio: 'inherit', cwd: here });
process.exit(r.status ?? 1);
